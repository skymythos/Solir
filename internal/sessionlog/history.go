package sessionlog

import (
	"errors"
	"slices"
	"strings"
)

const historyTailLimit = 10

const (
	RunRunning  = "running"
	RunAccepted = "accepted"
	RunDone     = "done"
	RunFailed   = "failed"
	RunStopped  = "stopped"
)

type SourceTurn struct {
	SessionID string
	RunID     string
	Receiver  string
}

func (ev EventEnvelope) BranchSource() *SourceTurn {
	if ev.Type != "chat.prompt" {
		return nil
	}
	if ev.Run == nil {
		return ev.SourceTurn
	}
	return &SourceTurn{SessionID: ev.SessionID, RunID: ev.Run.ID, Receiver: ev.Run.Receiver}
}

type Origin struct {
	Native   *NativeThread `json:"native,omitempty"`
	Context  string        `json:"context,omitempty"`
	Receiver string        `json:"receiver,omitempty"`
	Tool     string        `json:"tool,omitempty"`
}

type NativeThread struct {
	ThreadID string
	TurnID   string
	Account  string
	Scope    string
}

type RunFact struct {
	Restored                                              bool          `json:"-"`
	Epoch                                                 int64         `json:"-"`
	Native                                                *NativeThread `json:"native,omitempty"`
	ID, Status, Tool, Model, Effort, Mode, Role, Receiver string
	RequestDigest, Reviewed                               string
	AcceptedSeq                                           int64
}

type ThreadHistory struct {
	inherited                    map[string]SourceTurn
	lastInherited                string
	Origin                       *Origin
	Latest, Successful, Previous RunFact
	Reviewed                     string
	First                        EventEnvelope
	Tail                         []EventEnvelope
}

func (s *Store) History(id string) ThreadHistory {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.threads[id]
	if h == nil {
		return ThreadHistory{}
	}
	result := *h
	result.inherited = nil
	result.Tail = slices.Clone(h.Tail)
	return result
}

func (s *Store) InheritedTurn(id, run string) (SourceTurn, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.threads[id]
	if h == nil || s.rewriteErrors[id] != nil {
		return SourceTurn{}, false
	}
	if run == "" {
		run = h.lastInherited
	}
	source, ok := h.inherited[run]
	return source, ok
}

func (s *Store) indexHistoryLocked(id string, ev EventEnvelope) {
	h := s.threads[id]
	if h == nil {
		h = &ThreadHistory{}
		s.threads[id] = h
	}
	if ev.SourceTurn != nil && ev.Type == "chat.prompt" {
		if h.inherited == nil {
			h.inherited = make(map[string]SourceTurn)
		}
		h.inherited[ev.SourceTurn.RunID] = *ev.SourceTurn
		h.lastInherited = ev.SourceTurn.RunID
	}
	if ev.Origin != nil {
		h.Origin = ev.Origin
	}
	if ev.Run != nil {
		fact := *ev.Run
		fact.Epoch = ev.Epoch
		fact.Restored = ev.Restored
		h.apply(fact, ev.Seq)
	}
	if ev.BlockKind != BlockText || len(ev.Payload) == 0 {
		return
	}
	if h.First.Seq == 0 && ev.Type == "chat.prompt" {
		h.First = ev
	}
	h.Tail = append(h.Tail, ev)
	if len(h.Tail) > historyTailLimit {
		h.Tail = slices.Delete(h.Tail, 0, len(h.Tail)-historyTailLimit)
	}
}

func (h *ThreadHistory) apply(f RunFact, seq int64) {
	if f.Status == RunAccepted {
		f.AcceptedSeq = seq
		if strings.TrimSpace(f.Reviewed) != "" {
			h.Reviewed = f.Reviewed
			h.First = EventEnvelope{}
			h.Tail = nil
		}
		h.Previous = h.Latest
		h.Latest = f
		return
	}
	if h.Latest.ID != f.ID {
		return
	}
	h.Latest.Status = f.Status
	if f.Status == RunDone {
		h.Latest.Native = f.Native
		h.Successful = h.Latest
	}
}

func (s *Store) checkPhaseLocked(sid string, next *RunFact) error {
	if next.ID == "" {
		return errors.New("missing execution id")
	}
	var last RunFact
	if h := s.threads[sid]; h != nil {
		last = h.Latest
	}
	return last.transitionTo(next)
}

func (last RunFact) transitionTo(next *RunFact) error {
	open := last.Status == RunAccepted || last.Status == RunRunning
	if next.Status == RunAccepted {
		if open {
			return errors.New("unfinished thread execution")
		}
		return nil
	}
	if !open || last.ID != next.ID {
		return errors.New("execution no longer active")
	}
	switch next.Status {
	case RunRunning:
		if last.Status != RunAccepted {
			return errors.New("duplicate dispatch")
		}
	case RunDone:
		if last.Status != RunRunning {
			return errors.New("execution was never dispatched")
		}
	case RunFailed, RunStopped:
	default:
		return errors.New("invalid execution status")
	}
	return nil
}
