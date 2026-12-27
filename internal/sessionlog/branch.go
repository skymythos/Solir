package sessionlog

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const branchTurnLimit = 50

type BranchPoint struct {
	parent     string
	Events     []EventEnvelope
	Turn       RunFact
	Seq, Epoch int64
}

type BranchRequest struct {
	SessionID  string
	Seq, Epoch int64
	Anchor     string
	SideChat   bool
}

func (s *Store) Branch(req BranchRequest) (BranchPoint, error) {
	id, seq, epoch := req.SessionID, req.Seq, req.Epoch
	sid, err := parseSessionID(id)
	if err != nil || string(sid) != id || seq <= 0 {
		return BranchPoint{}, ErrHistoryChanged
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	sum := s.summaries[id]
	if sum == nil || sum.LastSeq < seq || (epoch != 0 && sum.Epoch != epoch) {
		return BranchPoint{}, ErrHistoryChanged
	}
	events, err := s.branchEvents(sid, req)
	if err != nil {
		return BranchPoint{}, err
	}
	point, err := branchThrough(events, seq, sum.Epoch, req.Anchor)
	point.parent = id
	return point, err
}

func (s *Store) branchEvents(id validatedSessionID, req BranchRequest) ([]EventEnvelope, error) {
	if !req.SideChat {
		return s.readSessionEventsLocked(id, 0)
	}
	if err := s.rewriteErrors[req.SessionID]; err != nil {
		return nil, err
	}
	paths, err := s.pageShards(id, req.Seq+2)
	if err != nil {
		return nil, err
	}
	var out []EventEnvelope
	turns := 0
	for i := len(paths) - 1; i >= 0 && turns < branchTurnLimit; i-- {
		events, err := pageShard(paths[i])
		if err != nil {
			return nil, err
		}
		for j := len(events) - 1; j >= 0 && turns < branchTurnLimit; j-- {
			ev := events[j]
			if !neededForContext(ev, req.Seq) {
				continue
			}
			out = append(out, ev)
			if ev.Type == "chat.prompt" {
				turns++
			}
		}
	}
	slices.Reverse(out)
	return out, nil
}

func neededForContext(ev EventEnvelope, seq int64) bool {
	if ev.Seq > seq {
		return ev.Seq == seq+1 && ev.Type == "run.done"
	}
	return ev.Seq == seq || ev.Type == "chat.prompt" || ev.BlockKind == BlockText || ev.Run != nil
}

func branchThrough(events []EventEnvelope, seq, epoch int64, anchor string) (BranchPoint, error) {
	var h ThreadHistory
	point := BranchPoint{Seq: seq, Epoch: epoch}
	matched := false
	for _, ev := range events {
		if ev.Seq == seq {
			matched = anchor == "" || ev.BlockID == anchor
		}
		if ev.Seq > seq && !includeInBranch(ev, h.Latest, anchor) {
			break
		}
		if ev.SourceTurn != nil {
			point.Turn.Receiver = ev.SourceTurn.Receiver
		}
		if ev.Run != nil {
			h.apply(*ev.Run, ev.Seq)
		}
		if !strings.HasPrefix(ev.Type, "run.") {
			point.Events = append(point.Events, ev)
			point.Seq = max(point.Seq, ev.Seq)
		}
	}
	if !matched || len(point.Events) == 0 {
		return BranchPoint{}, ErrHistoryChanged
	}
	if h.Latest.ID != "" {
		point.Turn = h.Latest
	}
	return point, nil
}

func includeInBranch(ev EventEnvelope, last RunFact, anchor string) bool {
	if ev.Type == "chat.prompt" {
		return false
	}
	if last.ID == "" {
		return anchor != "" && !strings.HasPrefix(ev.Type, "run.")
	}
	if last.Status != RunRunning && last.Status != RunAccepted {
		return false
	}
	if anchor != "" {
		return true
	}
	return ev.Run != nil && ev.Run.ID == last.ID
}

func (s *Store) CreateBranch(ctx context.Context, dest SessionSummary, point BranchPoint, origin Origin) (SessionSummary, error) {
	sid, err := parseSessionID(dest.ID)
	if err != nil || string(sid) != dest.ID || point.parent == dest.ID {
		return SessionSummary{}, errors.New("invalid branch target")
	}
	now := time.Now().UTC()
	sum := SessionSummary{ID: dest.ID, ProjectID: dest.ProjectID, Title: dest.Title, CLI: dest.CLI, CreatedAt: now, UpdatedAt: now, Epoch: s.epoch}
	events, err := s.branchEnvelopes(ctx, sid, point, origin, now)
	if err != nil {
		return SessionSummary{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	parent := s.summaries[point.parent]
	if parent == nil || parent.Epoch != point.Epoch || s.rewriteErrors[point.parent] != nil || s.summaries[dest.ID] != nil {
		return SessionSummary{}, ErrHistoryChanged
	}
	if err := ctx.Err(); err != nil {
		return SessionSummary{}, err
	}
	if err := os.MkdirAll(filepath.Join(s.rootDir, dest.ID), 0700); err != nil {
		return SessionSummary{}, err
	}
	if err := s.rewriteLocked(dest.ID, events); err != nil {
		return SessionSummary{}, err
	}
	s.restoreEventsLocked(&sum, events)
	s.summaries[dest.ID] = &sum
	s.refreshDerivedHistoryLocked(&sum, events)
	return sum, nil
}

func (s *Store) branchEnvelopes(ctx context.Context, sid validatedSessionID, point BranchPoint, origin Origin, now time.Time) ([]EventEnvelope, error) {
	events := make([]EventEnvelope, 0, len(point.Events)+1)
	for i, source := range point.Events {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if source.SessionID != point.parent || strings.HasPrefix(source.Type, "run.") || source.Seq > point.Seq {
			return nil, ErrHistoryChanged
		}
		payload, uri, err := s.branchPayload(sid, source)
		if err != nil {
			return nil, err
		}
		events = append(events, EventEnvelope{
			SessionID: string(sid), Epoch: s.epoch, Seq: int64(i) + 1, Type: source.Type,
			BlockID: fmt.Sprintf("blk-%s-%d", sid, source.Seq), BlockKind: source.BlockKind,
			SourceTurn: source.BranchSource(), CreatedAt: source.CreatedAt, Payload: payload, AttachmentURI: uri,
		})
	}
	return append(events, EventEnvelope{SessionID: string(sid), Epoch: s.epoch, Seq: int64(len(events)) + 1, Type: EventRunOrigin, CreatedAt: now, Origin: &origin}), nil
}

func (s *Store) branchPayload(sid validatedSessionID, source EventEnvelope) ([]byte, string, error) {
	if len(source.Payload) <= MaxInlinePayloadBytes {
		return source.Payload, "", nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.maybeOffloadPayloadLocked(sid, source.Payload)
}
