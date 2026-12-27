package connector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	methodWorkspacesSave = "workspaces.save"
	methodJobUpdate      = "job.update"
	methodRemoteStatus   = "remote.status"
)

const pairingRequestLimit = 15 * time.Second

const (
	connectorClientVersion = "2.0.0-solir"
	heartbeatInterval      = 20 * time.Second
	maxReconnectDelay      = 30 * time.Second
)

type Config struct {
	UserHome               string
	SandboxRoot            string
	Driver                 sandbox.Driver
	HTTPClient             *http.Client
	GetSecret              func(key string) (string, bool)
	PersistSecrets         func(setMap map[string]string, deleteKeys []string)
	OnStateChanged         func()
	OnTunnelOnline         func(clusterID string)
	OnRemoteEvent          func(clusterID string, ev RemoteWorkspaceEvent)
	PickDirectory          func(ctx context.Context, prompt string) (string, bool, error)
	OpenIDE                func(ctx context.Context, dirPath, target string, installIfMissing bool) (OpenIDEResult, error)
	OpenBrowserURL         func(ctx context.Context, rawURL string) (bool, error)
	DesktopVSCodeAvailable bool
}

type Manager struct {
	cfg        Config
	httpClient *http.Client
	jobs       *JobRegistry

	mu              sync.RWMutex
	profiles        map[string]ClusterProfile
	activeClusterID string
	session         *tunnelSession

	seq    atomic.Uint64
	wakeCh chan struct{}

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

func NewManager(cfg Config) *Manager {
	if cfg.Driver == nil {
		cfg.Driver = sandbox.NewDefaultDriver()
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{
			Timeout:   pairingRequestLimit,
			Transport: &http.Transport{Proxy: http.ProxyFromEnvironment},
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	m := &Manager{
		cfg:        cfg,
		httpClient: client,
		profiles:   make(map[string]ClusterProfile),
		wakeCh:     make(chan struct{}, 1),
		ctx:        ctx,
		cancel:     cancel,
	}
	m.jobs = NewJobRegistry(m.handleJobUpdate)
	m.wg.Add(1)
	go m.tunnelLoop()
	return m
}

func (m *Manager) baseCtx() context.Context {
	return m.ctx
}

func (m *Manager) Close() error {
	m.cancel()
	m.jobs.CancelAll()
	m.mu.Lock()
	sess := m.session
	m.session = nil
	m.mu.Unlock()
	if sess != nil {
		sess.closeConn()
	}
	m.wg.Wait()
	return nil
}

func (m *Manager) signalWake() {
	select {
	case m.wakeCh <- struct{}{}:
	default:
	}
}

func (m *Manager) LoadPersisted(activeClusterID string, profiles []ClusterProfile) {
	m.mu.Lock()
	m.profiles = make(map[string]ClusterProfile, len(profiles))
	for _, p := range profiles {
		if strings.TrimSpace(p.ClusterID) == "" {
			continue
		}
		cp := cloneProfile(p)
		if cp.Paired {
			cp.State = StateOffline
		} else {
			cp.State = StateUnpaired
		}
		m.profiles[cp.ClusterID] = cp
	}
	if _, ok := m.profiles[activeClusterID]; ok {
		m.activeClusterID = activeClusterID
	} else {
		m.activeClusterID = ""
		for id := range m.profiles {
			m.activeClusterID = id
			break
		}
	}
	m.mu.Unlock()
	m.signalWake()
}

func (m *Manager) SyncSecretUpdated() {
	m.signalWake()
}

func (m *Manager) Snapshot() Snapshot {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return Snapshot{
		ActiveClusterID: m.activeClusterID,
		Profiles:        sortedProfileSlice(m.profiles),
	}
}

func (m *Manager) activeDirectories() []DispatchedDirectory {
	m.mu.RLock()
	defer m.mu.RUnlock()
	p, ok := m.profiles[m.activeClusterID]
	if !ok {
		return nil
	}
	return cloneDirectories(p.Directories)
}

func (m *Manager) SaveWorkspaces(ctx context.Context, clusterID string, expectedRev uint64, dirs []DispatchedDirectory) (ClusterProfile, error) {
	validated, err := m.validateDirectoryList(dirs)
	if err != nil {
		return ClusterProfile{}, err
	}
	target := m.resolveTargetClusterID(clusterID)
	if target == "" {
		return ClusterProfile{}, ErrNotPaired
	}
	raw, err := m.CallRemoteRPC(ctx, target, methodWorkspacesSave, struct {
		ExpectedRevision uint64                `json:"expectedRevision"`
		Directories      []DispatchedDirectory `json:"directories"`
	}{ExpectedRevision: expectedRev, Directories: validated})
	if err != nil {
		if errors.Is(err, ErrOffline) {
			return m.saveLocalDirectoriesOffline(target, validated), nil
		}
		return ClusterProfile{}, err
	}
	var out struct {
		Revision    uint64                `json:"revision"`
		Directories []DispatchedDirectory `json:"directories"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return ClusterProfile{}, err
	}
	return m.applySyncedDirectories(target, out.Revision, out.Directories), nil
}

func (m *Manager) validateDirectoryList(dirs []DispatchedDirectory) ([]DispatchedDirectory, error) {
	validated := make([]DispatchedDirectory, 0, len(dirs))
	for _, d := range dirs {
		clean, err := sandbox.ValidateConnectorDirectory(d.Path, m.cfg.UserHome)
		if err != nil {
			return nil, fmt.Errorf("%w: %w", ErrForbiddenDirectory, err)
		}
		d.Path = clean
		if strings.TrimSpace(d.Label) == "" {
			parts := strings.Split(strings.TrimRight(clean, "/\\"), string(os.PathSeparator))
			d.Label = parts[len(parts)-1]
		}
		validated = append(validated, d)
	}
	return validated, nil
}

func (m *Manager) saveLocalDirectoriesOffline(clusterID string, dirs []DispatchedDirectory) ClusterProfile {
	m.mu.Lock()
	p := m.profiles[clusterID]
	p.Directories = cloneDirectories(dirs)
	m.profiles[clusterID] = p
	out := cloneProfile(p)
	m.mu.Unlock()
	m.notifyStateChanged()
	return out
}

func (m *Manager) applySyncedDirectories(clusterID string, revision uint64, dirs []DispatchedDirectory) ClusterProfile {
	m.mu.Lock()
	p, ok := m.profiles[clusterID]
	if !ok {
		m.mu.Unlock()
		return ClusterProfile{}
	}
	p.Revision = revision
	p.Directories = cloneDirectories(dirs)
	m.profiles[clusterID] = p
	out := cloneProfile(p)
	m.mu.Unlock()
	m.notifyStateChanged()
	return out
}

func (m *Manager) resolveTargetClusterID(explicit string) string {
	trimmed := strings.TrimSpace(explicit)
	if trimmed != "" {
		return trimmed
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.activeClusterID
}

func (m *Manager) SetBrowserMode(clusterID, mode string) (Snapshot, error) {
	cleanMode := strings.TrimSpace(mode)
	if cleanMode != BrowserModeIsolated && cleanMode != BrowserModeAttach {
		return Snapshot{}, ErrInvalidRequest
	}
	target := m.resolveTargetClusterID(clusterID)
	m.mu.Lock()
	p, ok := m.profiles[target]
	if !ok {
		m.mu.Unlock()
		return Snapshot{}, ErrNotPaired
	}
	p.Capabilities = m.resolvedCapabilities(p.Capabilities)
	p.Capabilities.BrowserMode = cleanMode
	m.profiles[target] = p
	snap := Snapshot{ActiveClusterID: m.activeClusterID, Profiles: sortedProfileSlice(m.profiles)}
	m.mu.Unlock()
	m.notifyStateChanged()
	return snap, nil
}

func (m *Manager) handleJobUpdate(status JobStatusPayload) {
	m.mu.RLock()
	cid := m.activeClusterID
	m.mu.RUnlock()
	if cid == "" {
		return
	}
	callCtx, cancel := jobUpdateBudget.bind(m.ctx)
	defer cancel()
	if _, err := m.CallRemoteRPC(callCtx, cid, methodJobUpdate, status); err != nil {
		_ = err
	}
}

func (m *Manager) fetchInitialRemoteStatus(clusterID string) {
	ctx, cancel := initialStatusBudget.bind(m.ctx)
	defer cancel()
	raw, err := m.CallRemoteRPC(ctx, clusterID, methodRemoteStatus, map[string]any{})
	if err != nil {
		return
	}
	var st struct {
		WorkspaceID string `json:"workspaceId"`
		DisplayName string `json:"displayName"`
		Email       string `json:"email"`
		Status      struct {
			State           string                `json:"state"`
			EnvironmentTier string                `json:"environmentTier"`
			Revision        uint64                `json:"revision"`
			Directories     []DispatchedDirectory `json:"dispatchedDirectories"`
		} `json:"status"`
	}
	if json.Unmarshal(raw, &st) != nil {
		return
	}
	m.applyRemoteStatus(clusterID, st.WorkspaceID, st.DisplayName, st.Email, st.Status.State, st.Status.EnvironmentTier, st.Status.Revision, st.Status.Directories)
}

func (m *Manager) applyRemoteStatus(
	clusterID, workspaceID, displayName, email, remoteState, envTier string,
	revision uint64,
	dirs []DispatchedDirectory,
) {
	m.mu.Lock()
	p, ok := m.profiles[clusterID]
	if !ok {
		m.mu.Unlock()
		return
	}
	if workspaceID != "" {
		p.WorkspaceID = workspaceID
	}
	if displayName != "" {
		p.UserDisplayName = displayName
	}
	if email != "" {
		p.UserEmail = email
	}
	if revision > 0 {
		p.Revision = revision
	}
	if dirs != nil {
		p.Directories = cloneDirectories(dirs)
	}
	p.Capabilities = m.resolvedCapabilities(p.Capabilities)
	if remoteState == StateDisabledWorkstation || strings.EqualFold(envTier, "workstation") {
		p.State = StateDisabledWorkstation
		p.StatusReason = "upgraded_to_workstation"
	}
	m.profiles[clusterID] = p
	m.mu.Unlock()
	m.notifyStateChanged()
}

func (m *Manager) setClusterState(clusterID, state, reason string) {
	m.mu.Lock()
	p, ok := m.profiles[clusterID]
	if !ok {
		m.mu.Unlock()
		return
	}
	p.State = state
	p.StatusReason = reason
	if state == StateOnline {
		p.LastSeenUnixMs = time.Now().UTC().UnixMilli()
	}
	m.profiles[clusterID] = p
	m.mu.Unlock()
	m.notifyStateChanged()
}

func (m *Manager) setClusterStateIfOnline(clusterID, nextState string) {
	m.mu.Lock()
	p, ok := m.profiles[clusterID]
	if !ok || p.State != StateOnline {
		m.mu.Unlock()
		return
	}
	p.State = nextState
	m.profiles[clusterID] = p
	m.mu.Unlock()
	m.notifyStateChanged()
}

func (m *Manager) notifyStateChanged() {
	if m.cfg.OnStateChanged != nil {
		m.cfg.OnStateChanged()
	}
}
