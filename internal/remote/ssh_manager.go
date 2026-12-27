package remote

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	DefaultSSHBinary        = "/usr/bin/ssh"
	DefaultSSHPort          = int32(22)
	DefaultRemoteSocketPath = ".solir/run/solird.sock"

	StateDisconnected = "disconnected"
	StateConnecting   = "connecting"
	StateConnected    = "connected"
	StateError        = "error"

	maxStderrBytes      = 4096
	maxHostIDSegmentLen = 32
	hostForbiddenChars  = "@/\\=%"
	userForbiddenChars  = "@:/\\=%"
)

type ManagerConfig struct {
	SolirHome string
	UserHome  string
	Driver    sandbox.Driver
	Layout    *sandbox.SandboxLayout
	SSHBinary string
	Now       func() time.Time
}

type persistedSSHHostsFile struct {
	Version int                    `json:"version"`
	Hosts   []persistedHostProfile `json:"hosts"`
}

func OpenManager(cfg ManagerConfig) (*Manager, error) {
	home, metaDir, err := statefile.EnsureMetaDir(cfg.SolirHome)
	if err != nil {
		return nil, err
	}
	driver := cfg.Driver
	if driver == nil {
		driver = sandbox.NewDefaultDriver()
	}
	sshBinary := strings.TrimSpace(cfg.SSHBinary)
	if sshBinary == "" {
		sshBinary = DefaultSSHBinary
	}
	userHome := resolveUserHome(cfg.UserHome)
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	m := &Manager{
		solirHome:  home,
		storePath:  filepath.Join(metaDir, "ssh_hosts.json"),
		userHome:   userHome,
		driver:     driver,
		layout:     cfg.Layout,
		sshBinary:  sshBinary,
		now:        nowFn,
		hosts:      make(map[string]*clefpb.SshHostProfile),
		tunnels:    make(map[string]*activeTunnel),
		connecting: make(map[string]bool),
	}
	if err := m.load(); err != nil {
		return nil, err
	}
	return m, nil
}

func resolveUserHome(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed != "" {
		return trimmed
	}
	detected, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return detected
}

func ValidateHostProfile(in *clefpb.SshHostProfile) (*clefpb.SshHostProfile, error) {
	if in == nil {
		return nil, errors.New("ssh host profile is required")
	}
	if !in.GetStrictKnownHosts() {
		return nil, errors.New("strict known_hosts verification cannot be disabled")
	}
	cleanID, err := validateHostID(in.GetId())
	if err != nil {
		return nil, err
	}
	if err := validateRequiredSSHToken("host", in.GetHost(), hostForbiddenChars); err != nil {
		return nil, err
	}
	if err := validateRequiredSSHToken("username", in.GetUsername(), userForbiddenChars); err != nil {
		return nil, err
	}
	port, err := normalizePort(in.GetPort())
	if err != nil {
		return nil, err
	}
	if err := validateOptionalHostPaths(in); err != nil {
		return nil, err
	}
	remoteSocket := in.GetRemoteSocketPath()
	if remoteSocket == "" {
		remoteSocket = DefaultRemoteSocketPath
	}
	name := strings.TrimSpace(in.GetName())
	if name == "" {
		name = in.GetHost()
	}
	return &clefpb.SshHostProfile{
		Id:                cleanID,
		Name:              name,
		Host:              in.GetHost(),
		Port:              port,
		Username:          in.GetUsername(),
		IdentityPath:      in.GetIdentityPath(),
		FidoResidentAuth:  in.GetFidoResidentAuth(),
		StrictKnownHosts:  true,
		KnownHostsPath:    in.GetKnownHostsPath(),
		RemoteSocketPath:  remoteSocket,
		LocalTunnelSocket: in.GetLocalTunnelSocket(),
		State:             in.GetState(),
		LastError:         in.GetLastError(),
		LastConnectedAt:   strings.TrimSpace(in.GetLastConnectedAt()),
	}, nil
}

func (m *Manager) Upsert(in *clefpb.SshHostProfile) (*clefpb.SshHostProfile, error) {
	if m == nil {
		return nil, errors.New("ssh host manager is nil")
	}
	valid, err := ValidateHostProfile(in)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.closed {
		return nil, errors.New("ssh host manager is closed")
	}
	if valid.Id == "" {
		generatedID, idErr := generateHostID(m.hosts)
		if idErr != nil {
			return nil, idErr
		}
		valid.Id = generatedID
	}
	prev, existed := m.hosts[valid.Id]
	applyRuntimeStateOnUpsert(valid, prev, m.tunnels[valid.Id] != nil)
	m.hosts[valid.Id] = valid
	if err := m.saveLocked(); err != nil {
		rollbackHostMutation(m.hosts, valid.Id, prev, existed)
		return nil, err
	}
	return proto.CloneOf(valid), nil
}

func applyRuntimeStateOnUpsert(dst, prev *clefpb.SshHostProfile, hasTunnel bool) {
	if hasTunnel && prev != nil {
		dst.State = prev.GetState()
		dst.LocalTunnelSocket = prev.GetLocalTunnelSocket()
		dst.LastError = prev.GetLastError()
		dst.LastConnectedAt = prev.GetLastConnectedAt()
		return
	}
	dst.State = StateDisconnected
	dst.LocalTunnelSocket = ""
	dst.LastError = ""
	if prev != nil && dst.LastConnectedAt == "" {
		dst.LastConnectedAt = prev.GetLastConnectedAt()
	}
}

func rollbackHostMutation(hosts map[string]*clefpb.SshHostProfile, id string, prev *clefpb.SshHostProfile, existed bool) {
	if existed {
		hosts[id] = prev
		return
	}
	delete(hosts, id)
}

func (m *Manager) Delete(hostID string) (bool, error) {
	if m == nil {
		return false, errors.New("ssh host manager is nil")
	}
	cleanID := strings.TrimSpace(hostID)
	if cleanID == "" {
		return false, errors.New("ssh host id is required")
	}
	m.mu.Lock()
	prev, exists := m.hosts[cleanID]
	if !exists {
		m.mu.Unlock()
		return false, nil
	}
	delete(m.hosts, cleanID)
	if err := m.saveLocked(); err != nil {
		m.hosts[cleanID] = prev
		m.mu.Unlock()
		return false, err
	}
	tunnel := m.tunnels[cleanID]
	delete(m.tunnels, cleanID)
	sockPath := prev.GetLocalTunnelSocket()
	if tunnel != nil {
		sockPath = tunnel.localSocket
	}
	m.mu.Unlock()

	if tunnel != nil {
		tunnel.cancel()
		<-tunnel.done
	}
	if err := removeSocketIfPresent(sockPath); err != nil {
		return true, err
	}
	return true, nil
}

func (m *Manager) EnsureConnectedSocket(ctx context.Context, hostID string) (string, error) {
	if m == nil {
		return "", errors.New("ssh host manager is nil")
	}
	cleanID := strings.TrimSpace(hostID)
	if cleanID == "" {
		return "", errors.New("ssh host id is required")
	}
	if prof, ok := m.Get(cleanID); ok && prof.GetState() == StateConnected {
		if sock := strings.TrimSpace(prof.GetLocalTunnelSocket()); sock != "" {
			return sock, nil
		}
	}
	connected, err := m.Connect(ctx, cleanID)
	if err != nil {
		return "", err
	}
	sock := strings.TrimSpace(connected.GetLocalTunnelSocket())
	if sock == "" {
		return "", fmt.Errorf("ssh host %q connected without local tunnel socket", cleanID)
	}
	return sock, nil
}

func (m *Manager) Connect(ctx context.Context, hostID string) (*clefpb.SshHostProfile, error) {
	if m == nil {
		return nil, errors.New("ssh host manager is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	cleanID := strings.TrimSpace(hostID)
	if cleanID == "" {
		return nil, errors.New("ssh host id is required")
	}
	profile, alreadyConnected, err := m.beginConnect(cleanID)
	if err != nil {
		return nil, err
	}
	if alreadyConnected {
		return profile, nil
	}
	prep, err := m.prepareTunnel(ctx, profile)
	if err != nil {
		m.failConnect(cleanID, err)
		return nil, err
	}
	connected, err := m.finishConnect(cleanID, prep)
	if err != nil {
		if abortErr := prep.abort(); abortErr != nil {
			err = fmt.Errorf("%w (abort: %w)", err, abortErr)
		}
		m.failConnect(cleanID, err)
		return nil, err
	}
	return connected, nil
}

func (m *Manager) Disconnect(hostID string) (*clefpb.SshHostProfile, error) {
	if m == nil {
		return nil, errors.New("ssh host manager is nil")
	}
	cleanID := strings.TrimSpace(hostID)
	if cleanID == "" {
		return nil, errors.New("ssh host id is required")
	}
	m.mu.Lock()
	host, exists := m.hosts[cleanID]
	if !exists {
		m.mu.Unlock()
		return nil, fmt.Errorf("ssh host %q not found", cleanID)
	}
	tunnel := m.tunnels[cleanID]
	delete(m.tunnels, cleanID)
	sockPath := host.GetLocalTunnelSocket()
	if tunnel != nil {
		sockPath = tunnel.localSocket
	}
	host.State = StateDisconnected
	host.LocalTunnelSocket = ""
	host.LastError = ""
	snapshot := proto.CloneOf(host)
	m.mu.Unlock()

	if tunnel != nil {
		tunnel.cancel()
		<-tunnel.done
	}
	if err := removeSocketIfPresent(sockPath); err != nil {
		return snapshot, err
	}
	return snapshot, nil
}

func (m *Manager) Close() error {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	m.closed = true
	active := make([]*activeTunnel, 0, len(m.tunnels))
	for id, tunnel := range m.tunnels {
		active = append(active, tunnel)
		delete(m.tunnels, id)
		if host, exists := m.hosts[id]; exists {
			host.State = StateDisconnected
			host.LocalTunnelSocket = ""
			host.LastError = ""
		}
	}
	m.mu.Unlock()

	for _, tunnel := range active {
		tunnel.cancel()
	}
	var firstErr error
	for _, tunnel := range active {
		<-tunnel.done
		if err := removeSocketIfPresent(tunnel.localSocket); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (m *Manager) Get(hostID string) (*clefpb.SshHostProfile, bool) {
	if m == nil {
		return nil, false
	}
	cleanID := strings.TrimSpace(hostID)
	if cleanID == "" {
		return nil, false
	}
	m.mu.RLock()
	host, ok := m.hosts[cleanID]
	var out *clefpb.SshHostProfile
	if ok {
		out = proto.CloneOf(host)
	}
	m.mu.RUnlock()
	return out, ok
}
