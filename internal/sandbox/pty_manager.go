package sandbox

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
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
	Source           PtySource
	HasInput         bool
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
	Source          PtySource
	selectingSource bool
	SessionID       string
	ProjectID       string
	Cwd             string
	Profile         PtyProfile
	Cols            uint16
	Rows            uint16
	Shell           string
	Args            []string
}

type PTYManagerConfig struct {
	Driver           Driver
	Policy           *PolicyStore
	UserHome         string
	ProxyURL         func() string
	ScrubBytes       func([]byte) []byte
	SecretValues     func() []string
	WriteStdinPolicy WriteStdinPolicyFunc
	OnOutput         func(sessionID string, profile PtyProfile, chunk []byte)
	OnExit           func(sessionID string, profile PtyProfile)
}

type PTYManager struct {
	ctx         context.Context
	cancel      context.CancelFunc
	driver      Driver
	policy      *PolicyStore
	userHome    string
	proxyURL    func() string
	scrub       func([]byte) []byte
	secrets     func() []string
	writePolicy WriteStdinPolicyFunc
	onOutput    func(sessionID string, profile PtyProfile, chunk []byte)
	onExit      func(sessionID string, profile PtyProfile)
	sandboxed   *ptyRegistry
	hostShell   *ptyRegistry
	closed      atomic.Bool
	seq         atomic.Int64
	wg          sync.WaitGroup
}

func NewPTYManager(cfg PTYManagerConfig) *PTYManager {
	drv := cfg.Driver
	if drv == nil {
		drv = NewDefaultDriver()
	}
	writePolicy := cfg.WriteStdinPolicy
	if writePolicy == nil {
		writePolicy = DefaultAgentWriteStdinPolicy
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &PTYManager{
		ctx:         ctx,
		cancel:      cancel,
		driver:      drv,
		policy:      cfg.Policy,
		userHome:    cfg.UserHome,
		proxyURL:    cfg.ProxyURL,
		scrub:       cfg.ScrubBytes,
		secrets:     cfg.SecretValues,
		writePolicy: writePolicy,
		onOutput:    cfg.OnOutput,
		onExit:      cfg.OnExit,
		sandboxed:   newPTYRegistry(),
		hostShell:   newPTYRegistry(),
	}
}

func (m *PTYManager) AgentView() *AgentPTYView {
	return &AgentPTYView{
		sandboxed:   m.sandboxed,
		writePolicy: m.writePolicy,
	}
}

func (m *PTYManager) ListForPairedPeer(projectID string) []PtySessionInfo {
	return m.AgentView().List(projectID)
}

func (m *PTYManager) ListAllLocal(projectID string) []PtySessionInfo {
	pid := strings.TrimSpace(projectID)
	out := m.sandboxed.list(pid)
	out = append(out, m.hostShell.list(pid)...)
	sortPTYInfos(out)
	return out
}

type parsedPTYSpawn struct {
	linked    bool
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
	if m.lookupLocal(spec.sessionID) != nil {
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
		source:           in.Source,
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
	if in.selectingSource {
		sess.prompt.Store(promptUsed)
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
	sess := m.lookupLocal(strings.TrimSpace(sessionID))
	if sess == nil {
		return fmt.Errorf("%w: %s", ErrPTYNotFound, sessionID)
	}
	return sess.write(data)
}

func (m *PTYManager) Resize(sessionID string, cols, rows uint16) (PtySessionInfo, error) {
	if m.closed.Load() {
		return PtySessionInfo{}, ErrPTYManagerClosed
	}
	sess := m.lookupLocal(strings.TrimSpace(sessionID))
	if sess == nil {
		return PtySessionInfo{}, fmt.Errorf("%w: %s", ErrPTYNotFound, sessionID)
	}
	return sess.resize(ClampPTYDimension(uint32(cols), defaultPTYCols), ClampPTYDimension(uint32(rows), defaultPTYRows))
}

func (m *PTYManager) Kill(sessionID string) (bool, error) {
	id := strings.TrimSpace(sessionID)
	if id == "" {
		return false, errors.New("session_id is required")
	}
	sess := m.removeLocal(id)
	if sess == nil {
		return false, fmt.Errorf("%w: %s", ErrPTYNotFound, id)
	}
	sess.terminate()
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

func (m *PTYManager) registerSession(sess *ptySession) error {
	if sess.profile == PtyProfileHostShell {
		return m.hostShell.insertUnique(sess.id, sess)
	}
	return m.sandboxed.insertUnique(sess.id, sess)
}

func (m *PTYManager) lookupLocal(id string) *ptySession {
	if s := m.sandboxed.get(id); s != nil {
		return s
	}
	return m.hostShell.get(id)
}

func (m *PTYManager) removeLocal(id string) *ptySession {
	if s := m.sandboxed.remove(id); s != nil {
		return s
	}
	return m.hostShell.remove(id)
}
