package sandbox

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/creack/pty"
)

type PtyProfile string

const (
	PtyProfileSandboxed PtyProfile = "sandboxed"
	PtyProfileHostShell PtyProfile = "host_shell"

	defaultPTYCols  uint16 = 80
	defaultPTYRows  uint16 = 24
	maxPTYDimension uint16 = 500
	ptyReadBufBytes        = 4096
	ptyDrainWait           = 500 * time.Millisecond
	ptyScrubFlush          = 20 * time.Millisecond
)

var (
	ErrPTYManagerClosed = errors.New("pty manager is closed")
	ErrPTYNotFound      = errors.New("pty session not found")
	ErrPTYAlreadyExists = errors.New("pty session already exists")
)

type PtySessionInfo struct {
	SessionID        string
	ProjectID        string
	Cwd              string
	Profile          PtyProfile
	Cols             uint16
	Rows             uint16
	Running          bool
	SandboxAutoAllow bool
	CreatedAtMs      int64
}

type PtySpawnInput struct {
	SessionID string
	ProjectID string
	Cwd       string
	Profile   PtyProfile
	Cols      uint16
	Rows      uint16
	Shell     string
	Args      []string
}

type PTYManagerConfig struct {
	Driver                  Driver
	Policy                  *PolicyStore
	UserHome                string
	ProxyURL                func() string
	ScrubBytes              func([]byte) []byte
	SecretValues            func() []string
	WriteStdinPolicy        WriteStdinPolicyFunc
	WriteStdinContextPolicy WriteStdinContextPolicyFunc
	OnOutput                func(sessionID string, profile PtyProfile, chunk []byte)
	OnExit                  func(sessionID string, profile PtyProfile)
	TerminalHostSocket      string
	TerminalHostBin         string
}

type ptyRegistry struct {
	mu       sync.RWMutex
	sessions map[string]*ptySession
}

func newPTYRegistry() *ptyRegistry {
	return &ptyRegistry{
		sessions: make(map[string]*ptySession),
	}
}

func (r *ptyRegistry) get(id string) (*ptySession, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	s, ok := r.sessions[id]
	return s, ok
}

func (r *ptyRegistry) insertUnique(id string, s *ptySession) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.sessions[id]; exists {
		return fmt.Errorf("%w: %s", ErrPTYAlreadyExists, id)
	}
	r.sessions[id] = s
	return nil
}

func (r *ptyRegistry) remove(id string) (*ptySession, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	s, ok := r.sessions[id]
	if ok {
		delete(r.sessions, id)
	}
	return s, ok
}

func (r *ptyRegistry) list(projectID string) []PtySessionInfo {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]PtySessionInfo, 0, len(r.sessions))
	for _, s := range r.sessions {
		if projectID != "" && s.projectID != projectID {
			continue
		}
		out = append(out, s.snapshot())
	}
	return out
}

func (r *ptyRegistry) drainAll() []*ptySession {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]*ptySession, 0, len(r.sessions))
	for id, s := range r.sessions {
		out = append(out, s)
		delete(r.sessions, id)
	}
	return out
}

type AgentPTYView struct {
	sandboxed   *ptyRegistry
	writePolicy WriteStdinContextPolicyFunc
}

func (v *AgentPTYView) List(projectID string) []PtySessionInfo {
	if v == nil || v.sandboxed == nil {
		return nil
	}
	out := v.sandboxed.list(strings.TrimSpace(projectID))
	sortPTYInfos(out)
	return out
}

func (v *AgentPTYView) Write(sessionID string, data []byte) error {
	return v.WriteContext(context.Background(), sessionID, data)
}

func (v *AgentPTYView) WriteContext(ctx context.Context, sessionID string, data []byte) error {
	if v == nil || v.sandboxed == nil {
		return ErrPTYNotFound
	}
	if ctx == nil {
		ctx = context.Background()
	}
	sess, ok := v.sandboxed.get(strings.TrimSpace(sessionID))
	if !ok {
		return fmt.Errorf("%w: %s", ErrPTYNotFound, sessionID)
	}
	if v.writePolicy == nil {
		return ErrPTYWriteDenied
	}
	if err := v.writePolicy(ctx, sess.snapshot(), data); err != nil {
		if errors.Is(err, ErrPTYWriteDenied) {
			return err
		}
		return fmt.Errorf("%w: %w", ErrPTYWriteDenied, err)
	}
	return sess.write(data)
}

type ptySession struct {
	id               string
	projectID        string
	cwd              string
	profile          PtyProfile
	sandboxAutoAllow bool
	createdAtMs      int64

	cmd       *exec.Cmd
	ptmx      *os.File
	cleanup   func()
	closeOnce sync.Once
	readDone  chan struct{}
	waitDone  chan struct{}

	mu      sync.Mutex
	cols    uint16
	rows    uint16
	running atomic.Bool
}

func (s *ptySession) snapshot() PtySessionInfo {
	s.mu.Lock()
	cols := s.cols
	rows := s.rows
	s.mu.Unlock()
	return PtySessionInfo{
		SessionID:        s.id,
		ProjectID:        s.projectID,
		Cwd:              s.cwd,
		Profile:          s.profile,
		Cols:             cols,
		Rows:             rows,
		Running:          s.running.Load(),
		SandboxAutoAllow: s.sandboxAutoAllow,
		CreatedAtMs:      s.createdAtMs,
	}
}

func (s *ptySession) write(data []byte) error {
	if len(data) == 0 {
		return nil
	}
	if !s.running.Load() {
		return fmt.Errorf("pty session %s is not running", s.id)
	}
	_, err := s.ptmx.Write(data)
	return err
}

func (s *ptySession) resize(cols, rows uint16) (PtySessionInfo, error) {
	if !s.running.Load() {
		return PtySessionInfo{}, fmt.Errorf("pty session %s is not running", s.id)
	}
	if err := pty.Setsize(s.ptmx, &pty.Winsize{Cols: cols, Rows: rows}); err != nil {
		return PtySessionInfo{}, err
	}
	s.mu.Lock()
	s.cols = cols
	s.rows = rows
	s.mu.Unlock()
	return s.snapshot(), nil
}

func (s *ptySession) closePTMX() {
	s.closeOnce.Do(func() {
		if s.ptmx == nil {
			return
		}
		if err := s.ptmx.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			slog.Debug("close pty master", "sessionId", s.id, "err", err)
		}
	})
}

func (s *ptySession) terminate() {
	s.running.Store(false)
	if s.cmd != nil && s.cmd.Process != nil {
		retireProcessTree(s.cmd.Process.Pid, 150*time.Millisecond)
	}
	s.closePTMX()
	<-s.waitDone
}

type PTYManager struct {
	ctx          context.Context
	cancel       context.CancelFunc
	driver       Driver
	policy       *PolicyStore
	userHome     string
	proxyURL     func() string
	scrub        func([]byte) []byte
	secrets      func() []string
	writePolicy  WriteStdinContextPolicyFunc
	onOutput     func(sessionID string, profile PtyProfile, chunk []byte)
	onExit       func(sessionID string, profile PtyProfile)
	terminalHost *TerminalHostClient
	sandboxed    *ptyRegistry
	hostShell    *ptyRegistry
	closed       atomic.Bool
	seq          atomic.Int64
	wg           sync.WaitGroup
}

func NewPTYManager(cfg PTYManagerConfig) *PTYManager {
	drv := cfg.Driver
	if drv == nil {
		drv = NewDefaultDriver()
	}
	writePolicy := cfg.WriteStdinContextPolicy
	if writePolicy == nil {
		basePolicy := cfg.WriteStdinPolicy
		if basePolicy == nil {
			basePolicy = DefaultAgentWriteStdinPolicy
		}
		writePolicy = func(_ context.Context, info PtySessionInfo, data []byte) error {
			return basePolicy(info, data)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &PTYManager{
		ctx:          ctx,
		cancel:       cancel,
		driver:       drv,
		policy:       cfg.Policy,
		userHome:     cfg.UserHome,
		proxyURL:     cfg.ProxyURL,
		scrub:        cfg.ScrubBytes,
		secrets:      cfg.SecretValues,
		writePolicy:  writePolicy,
		onOutput:     cfg.OnOutput,
		onExit:       cfg.OnExit,
		terminalHost: initPTYTerminalHost(ctx, cfg),
		sandboxed:    newPTYRegistry(),
		hostShell:    newPTYRegistry(),
	}
}

func initPTYTerminalHost(ctx context.Context, cfg PTYManagerConfig) *TerminalHostClient {
	sock := strings.TrimSpace(cfg.TerminalHostSocket)
	if sock == "" {
		return nil
	}
	var client *TerminalHostClient
	if strings.TrimSpace(cfg.TerminalHostBin) != "" {
		client = NewTerminalHostClientWithBinary(sock, cfg.TerminalHostBin)
	} else {
		client = NewTerminalHostClient(sock)
	}
	if err := client.EnsureRunning(ctx); err != nil && !errors.Is(err, ErrTerminalHostUnavailable) {
		slog.Debug("terminal host sidecar unavailable", "socket", sock, "err", err)
	}
	return client
}

func (m *PTYManager) ScrollbackForSession(ctx context.Context, sessionID string) ([]byte, error) {
	if m == nil || m.terminalHost == nil {
		return nil, nil
	}
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	data, err := m.terminalHost.ReadScrollback(ctx, sid)
	if errors.Is(err, ErrTerminalHostUnavailable) {
		return nil, nil
	}
	return data, err
}

func (m *PTYManager) mirrorPTYOutput(sessionID string, chunk []byte) {
	if m.terminalHost == nil || len(chunk) == 0 || !m.terminalHost.IsActive() {
		return
	}
	if err := m.terminalHost.PutChunk(m.ctx, sessionID, chunk); err != nil {
		slog.Debug("mirror pty output to terminal host failed", "sessionId", sessionID, "err", err)
	}
}

func (m *PTYManager) AgentView() *AgentPTYView {
	return &AgentPTYView{
		sandboxed:   m.sandboxed,
		writePolicy: m.writePolicy,
	}
}

func (m *PTYManager) ListForAgent(projectID string) []PtySessionInfo {
	out := m.sandboxed.list(strings.TrimSpace(projectID))
	sortPTYInfos(out)
	return out
}

func (m *PTYManager) ListForPairedPeer(projectID string) []PtySessionInfo {
	out := m.sandboxed.list(strings.TrimSpace(projectID))
	sortPTYInfos(out)
	return out
}

func (m *PTYManager) ListAllLocal(projectID string) []PtySessionInfo {
	pid := strings.TrimSpace(projectID)
	out := m.sandboxed.list(pid)
	out = append(out, m.hostShell.list(pid)...)
	sortPTYInfos(out)
	return out
}

type parsedPTYSpawn struct {
	sessionID string
	projectID string
	cwd       string
	profile   PtyProfile
	cols      uint16
	rows      uint16
	shell     string
	args      []string
}

func (m *PTYManager) Spawn(ctx context.Context, in PtySpawnInput) (PtySessionInfo, error) {
	if err := ctx.Err(); err != nil {
		return PtySessionInfo{}, err
	}
	if m.closed.Load() {
		return PtySessionInfo{}, ErrPTYManagerClosed
	}
	spec, err := m.parseSpawnInput(in)
	if err != nil {
		return PtySessionInfo{}, err
	}
	if m.sessionExists(spec.sessionID) {
		return PtySessionInfo{}, fmt.Errorf("%w: %s", ErrPTYAlreadyExists, spec.sessionID)
	}
	prepared, autoAllow, err := m.prepareCommand(m.ctx, spec)
	if err != nil {
		return PtySessionInfo{}, err
	}
	ptmx, err := pty.StartWithSize(prepared.Cmd, &pty.Winsize{Cols: spec.cols, Rows: spec.rows})
	if err != nil {
		prepared.Cleanup()
		return PtySessionInfo{}, fmt.Errorf("start pty: %w", err)
	}
	sess := &ptySession{
		id:               spec.sessionID,
		projectID:        spec.projectID,
		cwd:              spec.cwd,
		profile:          spec.profile,
		sandboxAutoAllow: autoAllow,
		createdAtMs:      time.Now().UTC().UnixMilli(),
		cmd:              prepared.Cmd,
		ptmx:             ptmx,
		cleanup:          prepared.Cleanup,
		readDone:         make(chan struct{}),
		waitDone:         make(chan struct{}),
		cols:             spec.cols,
		rows:             spec.rows,
	}
	sess.running.Store(true)
	if err := m.registerSession(sess); err != nil {
		sess.closePTMX()
		if prepared.Cmd.Process != nil {
			killProcessGroup(prepared.Cmd.Process.Pid)
		}
		if waitErr := prepared.Cmd.Wait(); waitErr != nil {
			slog.Debug("reap duplicate pty process", "err", waitErr)
		}
		prepared.Cleanup()
		return PtySessionInfo{}, err
	}
	m.startSessionLoops(sess)
	return sess.snapshot(), nil
}

func (m *PTYManager) Write(sessionID string, data []byte) error {
	if m.closed.Load() {
		return ErrPTYManagerClosed
	}
	sess, ok := m.lookupLocal(strings.TrimSpace(sessionID))
	if !ok {
		return fmt.Errorf("%w: %s", ErrPTYNotFound, sessionID)
	}
	return sess.write(data)
}

func (m *PTYManager) Resize(sessionID string, cols, rows uint16) (PtySessionInfo, error) {
	if m.closed.Load() {
		return PtySessionInfo{}, ErrPTYManagerClosed
	}
	sess, ok := m.lookupLocal(strings.TrimSpace(sessionID))
	if !ok {
		return PtySessionInfo{}, fmt.Errorf("%w: %s", ErrPTYNotFound, sessionID)
	}
	return sess.resize(ClampPTYDimension(uint32(cols), defaultPTYCols), ClampPTYDimension(uint32(rows), defaultPTYRows))
}

func (m *PTYManager) Kill(sessionID string) (bool, error) {
	id := strings.TrimSpace(sessionID)
	if id == "" {
		return false, errors.New("session_id is required")
	}
	sess, ok := m.removeLocal(id)
	if !ok {
		return false, fmt.Errorf("%w: %s", ErrPTYNotFound, id)
	}
	sess.terminate()
	if m.terminalHost != nil && m.terminalHost.IsActive() {
		if err := m.terminalHost.DeleteSession(m.ctx, id); err != nil {
			slog.Debug("delete terminal host scrollback failed", "sessionId", id, "err", err)
		}
	}
	return true, nil
}

func (m *PTYManager) Close() error {
	m.closed.Store(true)
	m.cancel()
	all := m.sandboxed.drainAll()
	all = append(all, m.hostShell.drainAll()...)
	for _, s := range all {
		s.terminate()
	}
	m.wg.Wait()
	return nil
}

func (m *PTYManager) parseSpawnInput(in PtySpawnInput) (parsedPTYSpawn, error) {
	profile, err := normalizePtyProfile(in.Profile)
	if err != nil {
		return parsedPTYSpawn{}, err
	}
	sessionID, err := m.normalizeSessionID(in.SessionID)
	if err != nil {
		return parsedPTYSpawn{}, err
	}
	cwd, err := m.resolveAndValidateCwd(in.Cwd, profile)
	if err != nil {
		return parsedPTYSpawn{}, err
	}
	shell, err := resolveShellBinary(in.Shell, profile)
	if err != nil {
		return parsedPTYSpawn{}, err
	}
	return parsedPTYSpawn{
		sessionID: sessionID,
		projectID: strings.TrimSpace(in.ProjectID),
		cwd:       cwd,
		profile:   profile,
		cols:      ClampPTYDimension(uint32(in.Cols), defaultPTYCols),
		rows:      ClampPTYDimension(uint32(in.Rows), defaultPTYRows),
		shell:     shell,
		args:      append([]string(nil), in.Args...),
	}, nil
}

func normalizePtyProfile(p PtyProfile) (PtyProfile, error) {
	switch p {
	case "", PtyProfileSandboxed:
		return PtyProfileSandboxed, nil
	case PtyProfileHostShell:
		return PtyProfileHostShell, nil
	default:
		return "", fmt.Errorf("invalid pty profile %q", p)
	}
}

func (m *PTYManager) normalizeSessionID(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fmt.Sprintf("pty-%d-%d", time.Now().UTC().UnixNano(), m.seq.Add(1)), nil
	}
	if strings.ContainsAny(trimmed, "/\\\x00\r\n") || strings.Contains(trimmed, "..") {
		return "", errors.New("invalid pty session_id")
	}
	return trimmed, nil
}

func (m *PTYManager) resolveAndValidateCwd(raw string, profile PtyProfile) (string, error) {
	candidate := strings.TrimSpace(raw)
	if candidate == "" {
		candidate = m.defaultCwd(profile)
	}
	if strings.ContainsAny(candidate, "\x00\r\n") {
		return "", errors.New("cwd cannot contain control characters")
	}
	expanded := filepath.Clean(expandHome(candidate, m.userHome))
	if profile == PtyProfileSandboxed {
		if err := ValidateGrantPath(expanded, m.userHome); err != nil {
			return "", err
		}
	}
	info, err := os.Stat(expanded)
	if err != nil {
		return "", fmt.Errorf("invalid pty cwd: %w", err)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("invalid pty cwd: %s is not a directory", expanded)
	}
	return expanded, nil
}

func (m *PTYManager) defaultCwd(profile PtyProfile) string {
	if profile == PtyProfileSandboxed && m.policy != nil {
		if layout, err := m.policy.Layout(); err == nil {
			return layout.ProfileHome(m.policy.Snapshot().ActiveProfileID)
		}
	}
	if strings.TrimSpace(m.userHome) != "" {
		return m.userHome
	}
	return os.TempDir()
}

func resolveShellBinary(raw string, profile PtyProfile) (string, error) {
	candidate := strings.TrimSpace(raw)
	if candidate == "" {
		candidate = defaultShellForProfile(profile)
	}
	if strings.ContainsAny(candidate, "\x00\r\n") {
		return "", errors.New("shell cannot contain control characters")
	}
	resolved, err := exec.LookPath(candidate)
	if err != nil {
		return "", fmt.Errorf("invalid shell binary %q: %w", candidate, err)
	}
	return resolved, nil
}

func defaultShellForProfile(profile PtyProfile) string {
	if profile == PtyProfileHostShell {
		if envShell := strings.TrimSpace(os.Getenv("SHELL")); envShell != "" {
			return envShell
		}
	}
	if runtime.GOOS == "darwin" {
		if _, err := os.Stat("/bin/zsh"); err == nil {
			return "/bin/zsh"
		}
	}
	return "/bin/sh"
}

func (m *PTYManager) prepareCommand(ctx context.Context, spec parsedPTYSpawn) (*PreparedCmd, bool, error) {
	if spec.profile == PtyProfileHostShell {
		cmd := exec.CommandContext(ctx, spec.shell, spec.args...)
		cmd.Dir = spec.cwd
		cmd.Env = buildHostShellEnv()
		return &PreparedCmd{Cmd: cmd, Cleanup: func() {}}, false, nil
	}
	if m.policy == nil {
		return nil, false, errors.New("sandbox policy store is required for sandboxed pty")
	}
	layout, err := m.policy.Layout()
	if err != nil {
		return nil, false, err
	}
	snap := m.policy.Snapshot()
	proxyURL := ""
	if m.proxyURL != nil {
		proxyURL = m.proxyURL()
	}
	prepared, err := m.driver.Prepare(ctx, ExecSpec{
		SessionID: "pty-" + spec.sessionID,
		ProfileID: snap.ActiveProfileID,
		WorkDir:   spec.cwd,
		Binary:    spec.shell,
		Args:      spec.args,
		Env: map[string]string{
			"TERM":               "xterm-256color",
			"SOLIR_PTY_PROFILE":  string(PtyProfileSandboxed),
			"SOLIR_PTY_SESSION":  spec.sessionID,
			"SOLIR_SANDBOX_AUTO": fmt.Sprintf("%t", snap.SandboxAutoAllow),
		},
		Layout:   layout,
		UserHome: m.userHome,
		Grants:   snap.PathGrants,
		ProxyURL: proxyURL,
	})
	if err != nil {
		return nil, false, err
	}
	return prepared, snap.SandboxAutoAllow, nil
}

func buildHostShellEnv() []string {
	env := os.Environ()
	hasTerm := false
	for _, entry := range env {
		if strings.HasPrefix(entry, "TERM=") {
			hasTerm = true
			break
		}
	}
	if !hasTerm {
		env = append(env, "TERM=xterm-256color")
	}
	return append(env, "SOLIR_PTY_PROFILE="+string(PtyProfileHostShell))
}

func (m *PTYManager) sessionExists(id string) bool {
	if _, ok := m.sandboxed.get(id); ok {
		return true
	}
	_, ok := m.hostShell.get(id)
	return ok
}

func (m *PTYManager) registerSession(sess *ptySession) error {
	if sess.profile == PtyProfileHostShell {
		return m.hostShell.insertUnique(sess.id, sess)
	}
	return m.sandboxed.insertUnique(sess.id, sess)
}

func (m *PTYManager) lookupLocal(id string) (*ptySession, bool) {
	if s, ok := m.sandboxed.get(id); ok {
		return s, true
	}
	return m.hostShell.get(id)
}

func (m *PTYManager) removeLocal(id string) (*ptySession, bool) {
	if s, ok := m.sandboxed.remove(id); ok {
		return s, true
	}
	return m.hostShell.remove(id)
}

func (m *PTYManager) startSessionLoops(sess *ptySession) {
	rawCh := make(chan []byte, 64)
	m.wg.Go(func() {
		defer close(rawCh)
		m.readLoop(sess, rawCh)
	})
	m.wg.Go(func() {
		defer close(sess.readDone)
		m.emitLoop(sess, rawCh)
	})
	m.wg.Go(func() {
		defer close(sess.waitDone)
		m.waitLoop(sess)
	})
}

func (m *PTYManager) readLoop(sess *ptySession, rawCh chan<- []byte) {
	buf := make([]byte, ptyReadBufBytes)
	for {
		n, err := sess.ptmx.Read(buf)
		if n > 0 {
			chunk := make([]byte, n)
			copy(chunk, buf[:n])
			rawCh <- chunk
		}
		if err != nil {
			if !errors.Is(err, io.EOF) && !errors.Is(err, os.ErrClosed) {
				slog.Debug("pty read loop ended", "sessionId", sess.id, "err", err)
			}
			return
		}
	}
}

func (m *PTYManager) emitLoop(sess *ptySession, rawCh <-chan []byte) {
	var carry []byte
	var flushCh <-chan time.Time
	var timer *time.Timer
	for {
		select {
		case chunk, ok := <-rawCh:
			if !ok {
				stopScrubTimer(timer)
				m.flushPTYChunk(sess, carry)
				return
			}
			stopScrubTimer(timer)
			flushCh = nil
			carry = m.emitScrubbed(sess, carry, chunk)
			if len(carry) > 0 {
				timer, flushCh = armScrubTimer(timer)
			}
		case <-flushCh:
			flushCh = nil
			m.flushPTYChunk(sess, carry)
			carry = nil
		}
	}
}

func armScrubTimer(timer *time.Timer) (*time.Timer, <-chan time.Time) {
	if timer == nil {
		t := time.NewTimer(ptyScrubFlush)
		return t, t.C
	}
	timer.Reset(ptyScrubFlush)
	return timer, timer.C
}

func stopScrubTimer(timer *time.Timer) {
	if timer == nil {
		return
	}
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
}

func (m *PTYManager) emitScrubbed(sess *ptySession, carry, chunk []byte) []byte {
	combined := make([]byte, 0, len(carry)+len(chunk))
	combined = append(combined, carry...)
	combined = append(combined, chunk...)
	if m.scrub != nil {
		combined = m.scrub(combined)
	}
	hold := m.trailingSecretPrefixLen(combined)
	emitLen := len(combined) - hold
	if emitLen > 0 {
		out := combined[:emitLen]
		m.mirrorPTYOutput(sess.id, out)
		if m.onOutput != nil {
			m.onOutput(sess.id, sess.profile, out)
		}
	}
	if hold == 0 {
		return nil
	}
	nextCarry := make([]byte, hold)
	copy(nextCarry, combined[emitLen:])
	return nextCarry
}

func (m *PTYManager) flushPTYChunk(sess *ptySession, carry []byte) {
	if len(carry) == 0 {
		return
	}
	out := carry
	if m.scrub != nil {
		out = m.scrub(out)
	}
	if len(out) > 0 {
		m.mirrorPTYOutput(sess.id, out)
		if m.onOutput != nil {
			m.onOutput(sess.id, sess.profile, out)
		}
	}
}

func (m *PTYManager) trailingSecretPrefixLen(data []byte) int {
	if m.secrets == nil || len(data) == 0 {
		return 0
	}
	best := 0
	for _, sec := range m.secrets() {
		if n := matchTrailingPrefix(data, []byte(sec)); n > best {
			best = n
		}
	}
	return best
}

func matchTrailingPrefix(data, secret []byte) int {
	if len(secret) <= 1 || len(data) == 0 {
		return 0
	}
	maxCheck := min(len(secret)-1, len(data))
	for k := maxCheck; k >= 1; k-- {
		if equalBytes(data[len(data)-k:], secret[:k]) {
			return k
		}
	}
	return 0
}

func equalBytes(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func (m *PTYManager) waitLoop(sess *ptySession) {
	if err := sess.cmd.Wait(); err != nil {
		slog.Debug("pty process exited", "sessionId", sess.id, "err", err)
	}
	sess.running.Store(false)
	timer := time.NewTimer(ptyDrainWait)
	select {
	case <-sess.readDone:
		timer.Stop()
	case <-timer.C:
		sess.closePTMX()
		<-sess.readDone
	}
	sess.closePTMX()
	if sess.cleanup != nil {
		sess.cleanup()
	}
	m.removeLocal(sess.id)
	if m.onExit != nil {
		m.onExit(sess.id, sess.profile)
	}
}

func ClampPTYDimension(raw uint32, fallback uint16) uint16 {
	if raw == 0 {
		return fallback
	}
	if raw > uint32(maxPTYDimension) {
		return maxPTYDimension
	}
	return uint16(raw)
}

func sortPTYInfos(items []PtySessionInfo) {
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAtMs != items[j].CreatedAtMs {
			return items[i].CreatedAtMs < items[j].CreatedAtMs
		}
		return items[i].SessionID < items[j].SessionID
	})
}
