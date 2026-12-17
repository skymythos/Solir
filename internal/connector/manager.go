package connector

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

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

type tunnelSession struct {
	clusterID string
	ws        *wsConn
	pendMu    sync.Mutex
	pending   map[string]chan Frame
	closed    chan struct{}
	closeOnce sync.Once
}

func (s *tunnelSession) closeConn() {
	s.closeOnce.Do(func() {
		close(s.closed)
		if err := s.ws.Close(); err != nil {
			_ = err
		}
		s.failAllPending("connector tunnel closed")
	})
}

func (s *tunnelSession) failAllPending(msg string) {
	s.pendMu.Lock()
	defer s.pendMu.Unlock()
	for id, ch := range s.pending {
		ch <- Frame{Type: "device_rpc_response", ID: id, Error: &RPCError{Code: "offline", Message: msg}}
		delete(s.pending, id)
	}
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
			Timeout:   15 * time.Second,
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

func (m *Manager) PairAndConnect(ctx context.Context, endpointURL, label, pairingCode, deviceName string) (ClusterProfile, error) {
	normalized, err := NormalizeEndpointURL(endpointURL)
	if err != nil {
		return ClusterProfile{}, err
	}
	code := strings.TrimSpace(pairingCode)
	if code == "" {
		return ClusterProfile{}, ErrInvalidRequest
	}
	clusterID := DeriveClusterID(normalized)
	devID, devLabel := resolveDeviceIdentity(deviceName)
	exchanged, err := m.exchangePairingCode(ctx, normalized, code, devID, devLabel)
	if err != nil {
		return ClusterProfile{}, err
	}
	if strings.TrimSpace(exchanged.Token) == "" {
		return ClusterProfile{}, errors.New("exchange did not return device credential")
	}
	if m.cfg.PersistSecrets != nil {
		m.cfg.PersistSecrets(map[string]string{ClusterSecretKey(clusterID): exchanged.Token}, nil)
	}
	profile := m.storePairedProfile(clusterID, normalized, label, exchanged.DeviceID, devLabel)
	m.signalWake()
	m.notifyStateChanged()
	return profile, nil
}

func (m *Manager) storePairedProfile(clusterID, endpoint, label, deviceID, deviceName string) ClusterProfile {
	m.mu.Lock()
	existing := m.profiles[clusterID]
	profile := ClusterProfile{
		ClusterID:      clusterID,
		Label:          defaultClusterLabel(endpoint, label),
		EndpointURL:    endpoint,
		Paired:         true,
		State:          StateConnecting,
		DeviceID:       deviceID,
		DeviceName:     deviceName,
		Revision:       existing.Revision,
		Directories:    cloneDirectories(existing.Directories),
		Capabilities:   m.resolvedCapabilities(existing.Capabilities),
		LastSeenUnixMs: time.Now().UTC().UnixMilli(),
	}
	m.profiles[clusterID] = profile
	m.activeClusterID = clusterID
	prev := m.session
	m.session = nil
	m.mu.Unlock()
	if prev != nil {
		prev.closeConn()
	}
	return cloneProfile(profile)
}

type exchangeResponse struct {
	DeviceID   string `json:"deviceId"`
	Token      string `json:"token"`
	TunnelPath string `json:"tunnelPath"`
}

func (m *Manager) exchangePairingCode(ctx context.Context, endpoint, code, deviceID, deviceName string) (exchangeResponse, error) {
	payload, err := json.Marshal(struct {
		Code       string `json:"code"`
		DeviceID   string `json:"deviceId"`
		DeviceName string `json:"deviceName"`
		OS         string `json:"os"`
		Arch       string `json:"arch"`
		Version    string `json:"version"`
	}{
		Code:       code,
		DeviceID:   deviceID,
		DeviceName: deviceName,
		OS:         runtime.GOOS,
		Arch:       runtime.GOARCH,
		Version:    connectorClientVersion,
	})
	if err != nil {
		return exchangeResponse{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint+"/api/v1/skybot/local-connector/device/exchange", bytes.NewReader(payload))
	if err != nil {
		return exchangeResponse{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return exchangeResponse{}, err
	}
	defer func() {
		if closeErr := resp.Body.Close(); closeErr != nil {
			_ = closeErr
		}
	}()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return exchangeResponse{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return exchangeResponse{}, fmt.Errorf("connector pairing failed (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var out exchangeResponse
	if err := json.Unmarshal(body, &out); err != nil {
		return exchangeResponse{}, err
	}
	return out, nil
}

func (m *Manager) SwitchCluster(_ context.Context, clusterID string) (Snapshot, error) {
	target := strings.TrimSpace(clusterID)
	m.mu.Lock()
	p, ok := m.profiles[target]
	if !ok {
		m.mu.Unlock()
		return Snapshot{}, ErrNotPaired
	}
	if m.activeClusterID == target {
		snap := Snapshot{ActiveClusterID: m.activeClusterID, Profiles: sortedProfileSlice(m.profiles)}
		m.mu.Unlock()
		return snap, nil
	}
	m.activeClusterID = target
	if p.Paired {
		p.State = StateConnecting
		m.profiles[target] = p
	}
	prev := m.session
	m.session = nil
	snap := Snapshot{ActiveClusterID: m.activeClusterID, Profiles: sortedProfileSlice(m.profiles)}
	m.mu.Unlock()
	if prev != nil {
		prev.closeConn()
	}
	m.signalWake()
	m.notifyStateChanged()
	return snap, nil
}

func (m *Manager) UnpairCluster(ctx context.Context, clusterID string) (Snapshot, error) {
	target := strings.TrimSpace(clusterID)
	if target == "" {
		m.mu.RLock()
		target = m.activeClusterID
		m.mu.RUnlock()
	}
	if target == "" {
		return m.Snapshot(), nil
	}
	if _, err := m.CallRemoteRPC(ctx, target, "device.unpair", map[string]any{}); err != nil {
		_ = err
	}
	if m.cfg.PersistSecrets != nil {
		m.cfg.PersistSecrets(nil, []string{ClusterSecretKey(target)})
	}
	snap := m.removeClusterProfile(target)
	m.signalWake()
	m.notifyStateChanged()
	return snap, nil
}

func (m *Manager) removeClusterProfile(target string) Snapshot {
	m.mu.Lock()
	var prev *tunnelSession
	if m.session != nil && m.session.clusterID == target {
		prev = m.session
		m.session = nil
	}
	delete(m.profiles, target)
	if m.activeClusterID == target {
		m.activeClusterID = ""
		for id := range m.profiles {
			m.activeClusterID = id
			break
		}
	}
	snap := Snapshot{ActiveClusterID: m.activeClusterID, Profiles: sortedProfileSlice(m.profiles)}
	m.mu.Unlock()
	if prev != nil {
		prev.closeConn()
	}
	return snap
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
	raw, err := m.CallRemoteRPC(ctx, target, "workspaces.save", struct {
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

func (m *Manager) CallRemoteRPC(ctx context.Context, clusterID, method string, params any) (json.RawMessage, error) {
	target := m.resolveTargetClusterID(clusterID)
	m.mu.RLock()
	sess := m.session
	m.mu.RUnlock()
	if sess == nil || (target != "" && sess.clusterID != target) {
		return nil, ErrOffline
	}
	rawParams, err := marshalOptionalJSON(params)
	if err != nil {
		return nil, err
	}
	id := fmt.Sprintf("dev-%d", m.seq.Add(1))
	ch := make(chan Frame, 1)
	sess.pendMu.Lock()
	sess.pending[id] = ch
	sess.pendMu.Unlock()
	defer removePendingRPC(sess, id)

	payload, err := json.Marshal(Frame{Type: "device_rpc_request", ID: id, Method: method, Params: rawParams})
	if err != nil {
		return nil, err
	}
	if err := sess.ws.WriteText(ctx, payload); err != nil {
		return nil, ErrOffline
	}
	select {
	case resp := <-ch:
		if resp.Error != nil {
			return nil, resp.Error
		}
		return resp.Result, nil
	case <-sess.closed:
		return nil, ErrOffline
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (m *Manager) SubscribeRemoteEvents(
	ctx context.Context,
	clusterID string,
	workspaceID string,
	conversationID string,
	afterCursor uint64,
) (string, []RemoteWorkspaceEvent, error) {
	raw, err := m.CallRemoteRPC(ctx, clusterID, "remote.events.subscribe", struct {
		WorkspaceID    string `json:"workspaceId,omitempty"`
		ConversationID string `json:"conversationId"`
		AfterCursor    uint64 `json:"afterCursor"`
	}{WorkspaceID: workspaceID, ConversationID: conversationID, AfterCursor: afterCursor})
	if err != nil {
		return "", nil, err
	}
	var res struct {
		SubscriptionID string                 `json:"subscriptionId"`
		Backlog        []RemoteWorkspaceEvent `json:"backlog"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", nil, err
	}
	return res.SubscriptionID, res.Backlog, nil
}

func (m *Manager) UnsubscribeRemoteEvents(ctx context.Context, clusterID, subscriptionID string) {
	if strings.TrimSpace(subscriptionID) == "" {
		return
	}
	if _, err := m.CallRemoteRPC(ctx, clusterID, "remote.events.unsubscribe", struct {
		SubscriptionID string `json:"subscriptionId"`
	}{SubscriptionID: subscriptionID}); err != nil {
		_ = err
	}
}

func (m *Manager) tunnelLoop() {
	defer m.wg.Done()
	backoff := time.Second
	for {
		if m.ctx.Err() != nil {
			return
		}
		clusterID, profile, token := m.activeTunnelTarget()
		if clusterID == "" || !profile.Paired || token == "" {
			if !waitWakeOrDone(m.ctx, m.wakeCh, 0) {
				return
			}
			backoff = time.Second
			continue
		}
		connectedAt := time.Now()
		m.runTunnelOnce(clusterID, profile.EndpointURL, token)
		if time.Since(connectedAt) > 10*time.Second {
			backoff = time.Second
		} else {
			backoff = min(backoff*2, maxReconnectDelay)
		}
		if !waitWakeOrDone(m.ctx, m.wakeCh, backoff) {
			return
		}
	}
}

func (m *Manager) activeTunnelTarget() (string, ClusterProfile, string) {
	m.mu.RLock()
	cid := m.activeClusterID
	profile := cloneProfile(m.profiles[cid])
	m.mu.RUnlock()
	if cid == "" || !profile.Paired || m.cfg.GetSecret == nil {
		return "", ClusterProfile{}, ""
	}
	token, ok := m.cfg.GetSecret(ClusterSecretKey(cid))
	if !ok || strings.TrimSpace(token) == "" {
		return "", ClusterProfile{}, ""
	}
	return cid, profile, token
}

func (m *Manager) runTunnelOnce(clusterID, endpointURL, token string) {
	tunnelURL, err := TunnelURLForEndpoint(endpointURL, "/connector/v1/tunnel")
	if err != nil {
		m.setClusterState(clusterID, StateOffline, err.Error())
		return
	}
	m.setClusterState(clusterID, StateConnecting, "")
	dialCtx, cancelDial := context.WithTimeout(m.ctx, 15*time.Second)
	ws, err := dialTunnelWS(dialCtx, tunnelURL, token)
	cancelDial()
	if err != nil {
		state := StateOffline
		if strings.Contains(err.Error(), "HTTP 401") || strings.Contains(err.Error(), "HTTP 403") {
			state = StateAuthError
		}
		m.setClusterState(clusterID, state, err.Error())
		return
	}

	sess := &tunnelSession{
		clusterID: clusterID,
		ws:        ws,
		pending:   make(map[string]chan Frame),
		closed:    make(chan struct{}),
	}
	m.mu.Lock()
	if m.activeClusterID != clusterID {
		m.mu.Unlock()
		sess.closeConn()
		return
	}
	m.session = sess
	m.mu.Unlock()

	m.setClusterState(clusterID, StateOnline, "")
	m.wg.Go(func() {
		m.fetchInitialRemoteStatus(clusterID)
		if m.cfg.OnTunnelOnline != nil {
			m.cfg.OnTunnelOnline(clusterID)
		}
	})
	m.serveSessionFrames(sess)

	m.mu.Lock()
	if m.session == sess {
		m.session = nil
	}
	m.mu.Unlock()
	sess.closeConn()
	m.setClusterStateIfOnline(clusterID, StateOffline)
}

func (m *Manager) serveSessionFrames(sess *tunnelSession) {
	hbDone := make(chan struct{})
	defer close(hbDone)
	m.wg.Go(func() {
		m.heartbeatLoop(sess, hbDone)
	})
	for {
		raw, err := sess.ws.ReadText(m.ctx)
		if err != nil {
			return
		}
		var frame Frame
		if uErr := json.Unmarshal(raw, &frame); uErr != nil {
			continue
		}
		m.dispatchSessionFrame(sess, frame)
	}
}

func (m *Manager) dispatchSessionFrame(sess *tunnelSession, frame Frame) {
	switch frame.Type {
	case "rpc_request":
		m.wg.Go(func() {
			m.replyIncomingRPC(sess, frame)
		})
	case "device_rpc_response":
		deliverPendingRPC(sess, frame)
	case "workspaces_sync":
		m.applySyncedDirectories(sess.clusterID, frame.Revision, frame.Dirs)
	case "remote_event":
		m.forwardRemoteEvent(sess.clusterID, frame.Event)
	}
}

func (m *Manager) replyIncomingRPC(sess *tunnelSession, frame Frame) {
	resp := m.handleDeviceRPCRequest(m.ctx, frame)
	payload, err := json.Marshal(resp)
	if err != nil {
		return
	}
	writeCtx, cancel := context.WithTimeout(m.ctx, 10*time.Second)
	defer cancel()
	if wErr := sess.ws.WriteText(writeCtx, payload); wErr != nil {
		_ = wErr
	}
}

func (m *Manager) forwardRemoteEvent(clusterID string, raw json.RawMessage) {
	if m.cfg.OnRemoteEvent == nil || len(raw) == 0 {
		return
	}
	var ev RemoteWorkspaceEvent
	if err := json.Unmarshal(raw, &ev); err != nil {
		return
	}
	m.cfg.OnRemoteEvent(clusterID, ev)
}

func (m *Manager) heartbeatLoop(sess *tunnelSession, done <-chan struct{}) {
	ticker := time.NewTicker(heartbeatInterval)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-sess.closed:
			return
		case <-m.ctx.Done():
			return
		case <-ticker.C:
			hbPayload := m.marshalHeartbeatPayload(sess.clusterID)
			writeCtx, cancel := context.WithTimeout(m.ctx, 5*time.Second)
			err := sess.ws.WriteText(writeCtx, hbPayload)
			cancel()
			if err != nil {
				sess.closeConn()
				return
			}
		}
	}
}

func (m *Manager) marshalHeartbeatPayload(clusterID string) []byte {
	m.mu.RLock()
	p := m.profiles[clusterID]
	m.mu.RUnlock()
	caps := m.resolvedCapabilities(p.Capabilities)
	raw, err := json.Marshal(struct {
		Type         string             `json:"type"`
		Capabilities DeviceCapabilities `json:"capabilities"`
	}{
		Type:         "heartbeat",
		Capabilities: caps,
	})
	if err != nil {
		return []byte(`{"type":"heartbeat"}`)
	}
	return raw
}

func (m *Manager) resolvedCapabilities(cur DeviceCapabilities) DeviceCapabilities {
	mode := strings.TrimSpace(cur.BrowserMode)
	if mode != BrowserModeAttach {
		mode = BrowserModeIsolated
	}
	return DeviceCapabilities{
		BrowserMode:            mode,
		DesktopVSCodeAvailable: cur.DesktopVSCodeAvailable || m.cfg.DesktopVSCodeAvailable,
		VSCodeWebAvailable:     cur.VSCodeWebAvailable,
		VSCodeWebSource:        cur.VSCodeWebSource,
	}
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
	callCtx, cancel := context.WithTimeout(m.ctx, 5*time.Second)
	defer cancel()
	if _, err := m.CallRemoteRPC(callCtx, cid, "job.update", status); err != nil {
		_ = err
	}
}

func (m *Manager) fetchInitialRemoteStatus(clusterID string) {
	ctx, cancel := context.WithTimeout(m.ctx, 10*time.Second)
	defer cancel()
	raw, err := m.CallRemoteRPC(ctx, clusterID, "remote.status", map[string]any{})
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

func waitWakeOrDone(ctx context.Context, wake <-chan struct{}, delay time.Duration) bool {
	if delay <= 0 {
		select {
		case <-ctx.Done():
			return false
		case <-wake:
			return true
		}
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-wake:
		return true
	case <-timer.C:
		return true
	}
}

func removePendingRPC(sess *tunnelSession, id string) {
	sess.pendMu.Lock()
	delete(sess.pending, id)
	sess.pendMu.Unlock()
}

func deliverPendingRPC(sess *tunnelSession, frame Frame) {
	sess.pendMu.Lock()
	ch, ok := sess.pending[frame.ID]
	if ok {
		delete(sess.pending, frame.ID)
	}
	sess.pendMu.Unlock()
	if ok {
		ch <- frame
	}
}

func marshalOptionalJSON(v any) (json.RawMessage, error) {
	if v == nil {
		return json.RawMessage(`{}`), nil
	}
	return json.Marshal(v)
}

func resolveDeviceIdentity(requestedName string) (string, string) {
	host, err := os.Hostname()
	if err != nil || strings.TrimSpace(host) == "" {
		host = "Solir Desktop"
	}
	name := strings.TrimSpace(requestedName)
	if name == "" {
		name = host
	}
	var raw [6]byte
	if _, rErr := rand.Read(raw[:]); rErr != nil {
		return "solir-desktop", name
	}
	return "solir-" + hex.EncodeToString(raw[:]), name
}
