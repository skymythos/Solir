package remote

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"google.golang.org/protobuf/proto"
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

type persistedHostProfile struct {
	ID                string `json:"id"`
	Name              string `json:"name"`
	Host              string `json:"host"`
	Port              int32  `json:"port"`
	Username          string `json:"username"`
	IdentityPath      string `json:"identityPath,omitempty"`
	FidoResidentAuth  bool   `json:"fidoResidentAuth,omitempty"`
	StrictKnownHosts  *bool  `json:"strictKnownHosts,omitempty"`
	KnownHostsPath    string `json:"knownHostsPath,omitempty"`
	RemoteSocketPath  string `json:"remoteSocketPath,omitempty"`
	LocalTunnelSocket string `json:"localTunnelSocket,omitempty"`
	State             string `json:"state,omitempty"`
	LastConnectedAt   string `json:"lastConnectedAt,omitempty"`
}

type activeTunnel struct {
	hostID      string
	localSocket string
	cancel      context.CancelFunc
	done        chan struct{}
}

type preparedTunnel struct {
	tunnel  *activeTunnel
	waitFn  func() error
	cleanup func()
	stderr  *limitedBuffer
}

type Manager struct {
	solirHome string
	storePath string
	userHome  string
	driver    sandbox.Driver
	layout    *sandbox.SandboxLayout
	sshBinary string
	now       func() time.Time

	mu         sync.RWMutex
	closed     bool
	hosts      map[string]*clefpb.SshHostProfile
	tunnels    map[string]*activeTunnel
	connecting map[string]bool
}

func OpenManager(cfg ManagerConfig) (*Manager, error) {
	home := strings.TrimSpace(cfg.SolirHome)
	if home == "" {
		return nil, errors.New("solir home directory is required")
	}
	metaDir := filepath.Join(home, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, fmt.Errorf("create remote meta dir: %w", err)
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

func validateOptionalHostPaths(in *clefpb.SshHostProfile) error {
	if err := validateOptionalSSHToken("identity_path", in.GetIdentityPath(), ""); err != nil {
		return err
	}
	if err := validateKnownHostsPath(in.GetKnownHostsPath()); err != nil {
		return err
	}
	return validateOptionalSSHToken("remote_socket_path", in.GetRemoteSocketPath(), ":")
}

func validateHostID(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	if err := validateSSHToken("id", raw); err != nil {
		return "", err
	}
	if strings.ContainsAny(raw, `/\`) || strings.Contains(raw, "..") {
		return "", errors.New("id must not contain path separators or traversal sequences")
	}
	return raw, nil
}

func validateRequiredSSHToken(field, value, forbiddenChars string) error {
	if value == "" {
		return fmt.Errorf("%s is required", field)
	}
	return validateOptionalSSHToken(field, value, forbiddenChars)
}

func validateOptionalSSHToken(field, value, forbiddenChars string) error {
	if value == "" {
		return nil
	}
	if err := validateSSHToken(field, value); err != nil {
		return err
	}
	if forbiddenChars != "" && strings.ContainsAny(value, forbiddenChars) {
		return fmt.Errorf("%s contains forbidden characters", field)
	}
	return nil
}

func validateSSHToken(field, value string) error {
	if strings.HasPrefix(value, "-") {
		return fmt.Errorf("%s must not start with '-'", field)
	}
	for _, r := range value {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return fmt.Errorf("%s must not contain whitespace or control characters", field)
		}
	}
	return nil
}

func validateKnownHostsPath(raw string) error {
	if raw == "" {
		return nil
	}
	if err := validateSSHToken("known_hosts_path", raw); err != nil {
		return err
	}
	if strings.EqualFold(raw, "none") || filepath.Clean(raw) == "/dev/null" {
		return errors.New("known_hosts_path cannot disable host key verification")
	}
	return nil
}

func validateLocalSocketPath(raw string) error {
	if raw == "" {
		return errors.New("local_tunnel_socket is required")
	}
	if err := validateSSHToken("local_tunnel_socket", raw); err != nil {
		return err
	}
	if strings.Contains(raw, ":") {
		return errors.New("local_tunnel_socket must not contain ':'")
	}
	return nil
}

func normalizePort(port int32) (int32, error) {
	if port == 0 {
		return DefaultSSHPort, nil
	}
	if port < 1 || port > 65535 {
		return 0, fmt.Errorf("ssh port %d must be between 1 and 65535", port)
	}
	return port, nil
}

func BuildSSHTunnelArgs(profile *clefpb.SshHostProfile, localSocket string) ([]string, error) {
	valid, err := ValidateHostProfile(profile)
	if err != nil {
		return nil, err
	}
	if localSocket == "" {
		localSocket = valid.GetLocalTunnelSocket()
	}
	if err := validateLocalSocketPath(localSocket); err != nil {
		return nil, err
	}
	knownHosts := valid.GetKnownHostsPath()
	if knownHosts == "" {
		knownHosts, err = defaultKnownHostsPath("", resolveUserHome(""))
		if err != nil {
			return nil, err
		}
	}
	if err := validateKnownHostsPath(knownHosts); err != nil {
		return nil, err
	}
	args := []string{
		"-N",
		"-T",
		"-o", "BatchMode=yes",
		"-o", "ExitOnForwardFailure=yes",
		"-o", "StrictHostKeyChecking=yes",
		"-o", "ServerAliveInterval=15",
		"-o", "ServerAliveCountMax=3",
		"-o", "UserKnownHostsFile=" + knownHosts,
		"-p", strconv.Itoa(int(valid.GetPort())),
		"-L", localSocket + ":" + valid.GetRemoteSocketPath(),
	}
	if valid.GetIdentityPath() != "" {
		args = append(args, "-i", valid.GetIdentityPath())
	}
	if valid.GetFidoResidentAuth() {
		args = append(args, "-o", "SecurityKeyProvider=internal", "-o", "IdentitiesOnly=yes")
	}
	args = append(args, valid.GetUsername()+"@"+valid.GetHost())
	return args, nil
}

func defaultKnownHostsPath(solirHome, userHome string) (string, error) {
	if userHome != "" {
		return filepath.Join(userHome, ".ssh", "known_hosts"), nil
	}
	if solirHome != "" {
		return filepath.Join(solirHome, "meta", "known_hosts"), nil
	}
	return "", errors.New("known_hosts_path is required")
}

func (m *Manager) List() []*clefpb.SshHostProfile {
	if m == nil {
		return nil
	}
	m.mu.RLock()
	out := make([]*clefpb.SshHostProfile, 0, len(m.hosts))
	for _, host := range m.hosts {
		out = append(out, cloneHostProfile(host))
	}
	m.mu.RUnlock()

	slices.SortFunc(out, compareHostProfiles)
	return out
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
		out = cloneHostProfile(host)
	}
	m.mu.RUnlock()
	return out, ok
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
	return cloneHostProfile(valid), nil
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

func (m *Manager) RegisterConnectedSocketForTest(hostID, socketPath string) {
	cleanID := strings.TrimSpace(hostID)
	cleanSock := strings.TrimSpace(socketPath)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.hosts == nil {
		m.hosts = make(map[string]*clefpb.SshHostProfile)
	}
	host := m.hosts[cleanID]
	if host == nil {
		host = &clefpb.SshHostProfile{
			Id:               cleanID,
			Name:             cleanID,
			Host:             "127.0.0.1",
			Port:             DefaultSSHPort,
			Username:         "test",
			StrictKnownHosts: true,
			RemoteSocketPath: DefaultRemoteSocketPath,
		}
		m.hosts[cleanID] = host
	}
	host.LocalTunnelSocket = cleanSock
	host.State = StateConnected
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

func (m *Manager) beginConnect(hostID string) (*clefpb.SshHostProfile, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.closed {
		return nil, false, errors.New("ssh host manager is closed")
	}
	host, exists := m.hosts[hostID]
	if !exists {
		return nil, false, fmt.Errorf("ssh host %q not found", hostID)
	}
	if m.tunnels[hostID] != nil {
		return cloneHostProfile(host), true, nil
	}
	if m.connecting[hostID] {
		return nil, false, fmt.Errorf("ssh host %q connection already in progress", hostID)
	}
	m.connecting[hostID] = true
	host.State = StateConnecting
	host.LastError = ""
	return cloneHostProfile(host), false, nil
}

func (m *Manager) failConnect(hostID string, connectErr error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	delete(m.connecting, hostID)
	host, exists := m.hosts[hostID]
	if !exists || m.tunnels[hostID] != nil {
		return
	}
	host.State = StateError
	host.LocalTunnelSocket = ""
	if connectErr != nil {
		host.LastError = connectErr.Error()
	}
}

func (m *Manager) prepareTunnel(ctx context.Context, profile *clefpb.SshHostProfile) (*preparedTunnel, error) {
	valid, err := ValidateHostProfile(profile)
	if err != nil {
		return nil, err
	}
	knownHostsPath, err := m.resolveKnownHostsPath(valid)
	if err != nil {
		return nil, err
	}
	if err := ensureKnownHostsFileExists(knownHostsPath); err != nil {
		return nil, err
	}
	runDir := filepath.Join(m.solirHome, "run")
	if err := os.MkdirAll(runDir, 0o700); err != nil {
		return nil, fmt.Errorf("create ssh tunnel run dir: %w", err)
	}
	localSocket := filepath.Join(runDir, fmt.Sprintf("ssh-%s.sock", sanitizeHostIDSegment(valid.GetId())))
	if err := removeSocketIfPresent(localSocket); err != nil {
		return nil, fmt.Errorf("remove stale tunnel socket: %w", err)
	}
	staged, err := stageProtectedSSHCreds(runDir, valid.GetId(), m.userHome, knownHostsPath, valid.GetIdentityPath())
	if err != nil {
		return nil, err
	}
	resolved := cloneHostProfile(valid)
	resolved.KnownHostsPath = staged.knownHostsPath
	resolved.IdentityPath = staged.identityPath
	args, err := BuildSSHTunnelArgs(resolved, localSocket)
	if err != nil {
		staged.cleanup()
		return nil, err
	}
	layout, err := m.resolveLayout()
	if err != nil {
		staged.cleanup()
		return nil, err
	}
	prep, err := m.startTunnelCommand(ctx, resolved, layout, runDir, staged.knownHostsPath, localSocket, args)
	if err != nil {
		staged.cleanup()
		return nil, err
	}
	baseCleanup := prep.cleanup
	prep.cleanup = func() {
		if baseCleanup != nil {
			baseCleanup()
		}
		staged.cleanup()
	}
	return prep, nil
}

func (m *Manager) startTunnelCommand(
	ctx context.Context,
	profile *clefpb.SshHostProfile,
	layout *sandbox.SandboxLayout,
	runDir, knownHostsPath, localSocket string,
	args []string,
) (*preparedTunnel, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	tunnelCtx, cancel := context.WithCancel(context.Background())
	spec := sandbox.ExecSpec{
		SessionID:   "ssh-" + sanitizeHostIDSegment(profile.GetId()),
		ProfileID:   "default",
		Binary:      m.sshBinary,
		Args:        args,
		AllowDirect: true,
		Layout:      layout,
		UserHome:    m.userHome,
		Grants:      buildSSHGrants(runDir, knownHostsPath, profile.GetIdentityPath(), m.userHome),
	}
	prepared, err := m.driver.Prepare(tunnelCtx, spec)
	if err != nil {
		cancel()
		return nil, fmt.Errorf("prepare ssh tunnel: %w", err)
	}
	if prepared == nil || prepared.Cmd == nil {
		cancel()
		if prepared != nil && prepared.Cleanup != nil {
			prepared.Cleanup()
		}
		return nil, errors.New("sandbox driver returned empty command")
	}
	if err := ctx.Err(); err != nil {
		cancel()
		if prepared.Cleanup != nil {
			prepared.Cleanup()
		}
		return nil, err
	}
	stderrBuf := &limitedBuffer{max: maxStderrBytes}
	prepared.Cmd.Stderr = stderrBuf
	if err := prepared.Cmd.Start(); err != nil {
		cancel()
		if prepared.Cleanup != nil {
			prepared.Cleanup()
		}
		return nil, fmt.Errorf("start ssh tunnel: %w", err)
	}
	return &preparedTunnel{
		tunnel: &activeTunnel{
			hostID:      profile.GetId(),
			localSocket: localSocket,
			cancel:      cancel,
			done:        make(chan struct{}),
		},
		waitFn:  prepared.Cmd.Wait,
		cleanup: prepared.Cleanup,
		stderr:  stderrBuf,
	}, nil
}

func (m *Manager) finishConnect(hostID string, prep *preparedTunnel) (*clefpb.SshHostProfile, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	delete(m.connecting, hostID)
	if m.closed {
		return nil, errors.New("ssh host manager is closed")
	}
	host, exists := m.hosts[hostID]
	if !exists {
		return nil, fmt.Errorf("ssh host %q was deleted during connect", hostID)
	}
	prevConnectedAt := host.LastConnectedAt
	host.State = StateConnected
	host.LocalTunnelSocket = prep.tunnel.localSocket
	host.LastError = ""
	host.LastConnectedAt = m.now().UTC().Format(time.RFC3339)
	if err := m.saveLocked(); err != nil {
		host.LastConnectedAt = prevConnectedAt
		return nil, err
	}
	m.tunnels[hostID] = prep.tunnel
	go m.watchTunnel(prep.tunnel, prep.waitFn, prep.cleanup, prep.stderr)
	return cloneHostProfile(host), nil
}

func (p *preparedTunnel) abort() error {
	p.tunnel.cancel()
	waitErr := p.waitFn()
	if p.cleanup != nil {
		p.cleanup()
	}
	rmErr := removeSocketIfPresent(p.tunnel.localSocket)
	if rmErr != nil {
		return rmErr
	}
	return waitErr
}

func (m *Manager) watchTunnel(
	tunnel *activeTunnel,
	waitFn func() error,
	cleanup func(),
	stderr *limitedBuffer,
) {
	defer close(tunnel.done)
	defer tunnel.cancel()

	waitErr := waitFn()
	if cleanup != nil {
		cleanup()
	}
	rmErr := removeSocketIfPresent(tunnel.localSocket)
	m.recordTunnelExit(tunnel, waitErr, rmErr, stderr)
}

func (m *Manager) recordTunnelExit(tunnel *activeTunnel, waitErr, rmErr error, stderr *limitedBuffer) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.tunnels[tunnel.hostID] != tunnel {
		return
	}
	delete(m.tunnels, tunnel.hostID)
	host, exists := m.hosts[tunnel.hostID]
	if !exists {
		return
	}
	host.LocalTunnelSocket = ""
	if waitErr != nil {
		host.State = StateError
		host.LastError = formatTunnelExitError(waitErr, stderr)
		return
	}
	if rmErr != nil {
		host.State = StateError
		host.LastError = rmErr.Error()
		return
	}
	host.State = StateDisconnected
	host.LastError = ""
}

func formatTunnelExitError(waitErr error, stderr *limitedBuffer) string {
	if stderr == nil {
		return waitErr.Error()
	}
	msg := strings.TrimSpace(stderr.String())
	if msg == "" {
		return waitErr.Error()
	}
	return fmt.Sprintf("%v: %s", waitErr, msg)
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
	snapshot := cloneHostProfile(host)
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

func (m *Manager) tunnelDone(hostID string) <-chan struct{} {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if tunnel := m.tunnels[hostID]; tunnel != nil {
		return tunnel.done
	}
	return nil
}

func (m *Manager) resolveKnownHostsPath(profile *clefpb.SshHostProfile) (string, error) {
	if profile.GetKnownHostsPath() != "" {
		return profile.GetKnownHostsPath(), nil
	}
	return defaultKnownHostsPath(m.solirHome, m.userHome)
}

func (m *Manager) resolveLayout() (*sandbox.SandboxLayout, error) {
	if m.layout != nil {
		return m.layout, nil
	}
	return sandbox.NewLayout(filepath.Join(m.solirHome, "sandbox"))
}

func ensureKnownHostsFileExists(path string) error {
	if err := validateKnownHostsPath(path); err != nil {
		return err
	}
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("strict known_hosts file missing (%s): %w", path, err)
	}
	if info.IsDir() {
		return fmt.Errorf("strict known_hosts path %q is a directory", path)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("strict known_hosts path %q must be a regular file", path)
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err == nil && filepath.Clean(resolved) == "/dev/null" {
		return errors.New("known_hosts_path cannot disable host key verification")
	}
	return nil
}

func buildSSHGrants(runDir, knownHostsPath, identityPath, userHome string) []sandbox.PathGrant {
	grants := []sandbox.PathGrant{
		{Path: runDir, Access: sandbox.AccessReadWrite, Scope: sandbox.ScopeOnce},
	}
	if knownHostsPath != "" && sandbox.ValidateGrantPath(knownHostsPath, userHome) == nil {
		grants = append(grants, sandbox.PathGrant{
			Path:   knownHostsPath,
			Access: sandbox.AccessReadOnly,
			Scope:  sandbox.ScopeOnce,
		})
	}
	if identityPath != "" && sandbox.ValidateGrantPath(identityPath, userHome) == nil {
		grants = append(grants, sandbox.PathGrant{
			Path:   identityPath,
			Access: sandbox.AccessReadOnly,
			Scope:  sandbox.ScopeOnce,
		})
	}
	return grants
}

func (m *Manager) load() error {
	raw, err := os.ReadFile(m.storePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read ssh hosts config: %w", err)
	}
	var payload persistedSSHHostsFile
	if err := json.Unmarshal(raw, &payload); err != nil {
		return fmt.Errorf("decode ssh hosts config: %w", err)
	}
	loaded := make(map[string]*clefpb.SshHostProfile, len(payload.Hosts))
	for _, rec := range payload.Hosts {
		profile, err := decodePersistedHostProfile(rec)
		if err != nil {
			return err
		}
		loaded[profile.Id] = profile
	}
	m.hosts = loaded
	return nil
}

func decodePersistedHostProfile(rec persistedHostProfile) (*clefpb.SshHostProfile, error) {
	if rec.ID == "" {
		return nil, errors.New("persisted ssh host entry missing id")
	}
	strictKnownHosts := true
	if rec.StrictKnownHosts != nil {
		strictKnownHosts = *rec.StrictKnownHosts
	}
	candidate := &clefpb.SshHostProfile{
		Id:               rec.ID,
		Name:             rec.Name,
		Host:             rec.Host,
		Port:             rec.Port,
		Username:         rec.Username,
		IdentityPath:     rec.IdentityPath,
		FidoResidentAuth: rec.FidoResidentAuth,
		StrictKnownHosts: strictKnownHosts,
		KnownHostsPath:   rec.KnownHostsPath,
		RemoteSocketPath: rec.RemoteSocketPath,
		LastConnectedAt:  rec.LastConnectedAt,
	}
	valid, err := ValidateHostProfile(candidate)
	if err != nil {
		return nil, fmt.Errorf("invalid persisted ssh host %q: %w", rec.ID, err)
	}
	valid.State = StateDisconnected
	valid.LocalTunnelSocket = ""
	valid.LastError = ""
	return valid, nil
}

func (m *Manager) saveLocked() error {
	ids := make([]string, 0, len(m.hosts))
	for id := range m.hosts {
		ids = append(ids, id)
	}
	slices.Sort(ids)

	items := make([]persistedHostProfile, 0, len(ids))
	for _, id := range ids {
		host := m.hosts[id]
		strict := host.GetStrictKnownHosts()
		items = append(items, persistedHostProfile{
			ID:               host.GetId(),
			Name:             host.GetName(),
			Host:             host.GetHost(),
			Port:             host.GetPort(),
			Username:         host.GetUsername(),
			IdentityPath:     host.GetIdentityPath(),
			FidoResidentAuth: host.GetFidoResidentAuth(),
			StrictKnownHosts: &strict,
			KnownHostsPath:   host.GetKnownHostsPath(),
			RemoteSocketPath: host.GetRemoteSocketPath(),
			State:            StateDisconnected,
			LastConnectedAt:  host.GetLastConnectedAt(),
		})
	}
	raw, err := json.MarshalIndent(persistedSSHHostsFile{
		Version: 1,
		Hosts:   items,
	}, "", "  ")
	if err != nil {
		return fmt.Errorf("encode ssh hosts config: %w", err)
	}
	return writeFileAtomic0600(m.storePath, raw)
}

func writeFileAtomic0600(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(dir, ".solir-ssh-hosts-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmpFile.Chmod(0o600); err != nil {
		return err
	}
	if _, err := tmpFile.Write(data); err != nil {
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	committed = true
	return nil
}

func removeSocketIfPresent(path string) error {
	if strings.TrimSpace(path) == "" {
		return nil
	}
	err := os.Remove(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func generateHostID(existing map[string]*clefpb.SshHostProfile) (string, error) {
	var raw [6]byte
	for range 8 {
		if _, err := rand.Read(raw[:]); err != nil {
			return "", fmt.Errorf("generate ssh host id: %w", err)
		}
		candidate := "ssh-" + hex.EncodeToString(raw[:])
		if _, collision := existing[candidate]; !collision {
			return candidate, nil
		}
	}
	return "", errors.New("unable to allocate unique ssh host id")
}

func sanitizeHostIDSegment(raw string) string {
	var b strings.Builder
	b.Grow(min(len(raw), maxHostIDSegmentLen))
	for _, r := range raw {
		if b.Len() >= maxHostIDSegmentLen {
			break
		}
		if isSafeSegmentRune(r) {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	if b.Len() == 0 {
		return "host"
	}
	return b.String()
}

func isSafeSegmentRune(r rune) bool {
	isLower := r >= 'a' && r <= 'z'
	isUpper := r >= 'A' && r <= 'Z'
	isDigit := r >= '0' && r <= '9'
	return isLower || isUpper || isDigit || r == '-' || r == '_'
}

func cloneHostProfile(in *clefpb.SshHostProfile) *clefpb.SshHostProfile {
	if in == nil {
		return nil
	}
	cloned, ok := proto.Clone(in).(*clefpb.SshHostProfile)
	if !ok {
		return &clefpb.SshHostProfile{}
	}
	return cloned
}

func compareHostProfiles(a, b *clefpb.SshHostProfile) int {
	if cmp := strings.Compare(strings.ToLower(a.GetName()), strings.ToLower(b.GetName())); cmp != 0 {
		return cmp
	}
	if cmp := strings.Compare(a.GetName(), b.GetName()); cmp != 0 {
		return cmp
	}
	return strings.Compare(a.GetId(), b.GetId())
}

type limitedBuffer struct {
	mu  sync.Mutex
	max int
	buf bytes.Buffer
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	total := len(p)
	remaining := b.max - b.buf.Len()
	if remaining <= 0 {
		return total, nil
	}
	if len(p) > remaining {
		p = p[:remaining]
	}
	if _, err := b.buf.Write(p); err != nil {
		return 0, err
	}
	return total, nil
}

func (b *limitedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
