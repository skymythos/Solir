package sandbox

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/creack/pty"
)

type ptyRegistry struct {
	mu       sync.RWMutex
	sessions map[string]*ptySession
}

func newPTYRegistry() *ptyRegistry {
	return &ptyRegistry{
		sessions: make(map[string]*ptySession),
	}
}

func (r *ptyRegistry) get(id string) *ptySession {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.sessions[id]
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

func (r *ptyRegistry) remove(id string) *ptySession {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := r.sessions[id]
	delete(r.sessions, id)
	return s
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
	writePolicy WriteStdinPolicyFunc
}

func (v *AgentPTYView) List(projectID string) []PtySessionInfo {
	if v == nil || v.sandboxed == nil {
		return nil
	}
	out := v.sandboxed.list(strings.TrimSpace(projectID))
	out = slices.DeleteFunc(out, func(s PtySessionInfo) bool { return s.Source.Key != "" })
	sortPTYInfos(out)
	return out
}

func (v *AgentPTYView) Write(ctx context.Context, sessionID string, data []byte) error {
	if v == nil || v.sandboxed == nil {
		return ErrPTYNotFound
	}
	if ctx == nil {
		ctx = context.Background()
	}
	sess := v.sandboxed.get(strings.TrimSpace(sessionID))
	if sess == nil {
		return fmt.Errorf("%w: %s", ErrPTYNotFound, sessionID)
	}
	if sess.source.Key != "" || v.writePolicy == nil {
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
	source           PtySource
	prompt           atomic.Uint32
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
		Source:           s.source,
		HasInput:         s.prompt.Load() != promptReady,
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
	if !s.acceptInput() {
		return ErrPTYWriteDenied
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
		ptyProcessTree().Retire(s.cmd.Process.Pid)
	}
	s.closePTMX()
	<-s.waitDone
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
