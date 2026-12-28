package sessionlog

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"time"
)

const maxResponses = 32
const maxResponseBytes = 32 << 20

type ResponseTarget struct {
	SessionID string
	PromptReplacement
	Index    int
	Receiver string
}

func (ev EventEnvelope) ResponseIndex() int {
	return max(0, slices.Index(ev.Responses, ""))
}

func (s *Store) responseFile(id validatedSessionID, digest string) string {
	return filepath.Join(s.rootDir, string(id), "responses", digest)
}

func (ev EventEnvelope) responseSlots(index int) ([]string, error) {
	refs := slices.Clone(ev.Responses)
	if len(refs) == 0 {
		refs = []string{""}
	}
	if index == len(refs) && len(refs) < maxResponses {
		refs = append(refs, "")
	}
	if index < 0 || index >= len(refs) || len(refs) > maxResponses {
		return nil, errors.New("response history limit reached")
	}
	return refs, nil
}

func (s *Store) archiveResponse(id validatedSessionID, tail []EventEnvelope, index int) ([]string, error) {
	if len(tail) == 0 {
		return nil, ErrHistoryChanged
	}
	refs, err := tail[0].responseSlots(index)
	if err != nil {
		return nil, err
	}
	current := tail[0].ResponseIndex()
	if current == index || refs[current] != "" {
		return nil, ErrHistoryChanged
	}
	snapshot := make([]EventEnvelope, len(tail))
	copy(snapshot, tail)
	snapshot[0].Responses = nil
	data, err := encodeResponse(snapshot)
	if err != nil {
		return nil, err
	}
	digest := digestOf(data)
	if err = s.responseCapacity(id, refs[index], len(data)); err != nil {
		return nil, err
	}
	if err = s.storeResponse(id, digest, data); err != nil {
		return nil, err
	}
	refs[current], refs[index] = digest, ""
	return refs, nil
}

func (s *Store) storeResponse(id validatedSessionID, digest string, data []byte) error {
	root, err := s.digestDirectory(id, "responses", true)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	return writeDigestFile(root, digest, data)
}

func encodeResponse(events []EventEnvelope) ([]byte, error) {
	size := 0
	for _, ev := range events {
		size += len(ev.Payload)
		if size > maxResponseBytes {
			return nil, errors.New("response history too large")
		}
	}
	data, err := json.Marshal(events)
	if err != nil {
		return nil, err
	}
	if len(data) > maxResponseBytes {
		return nil, errors.New("response history too large")
	}
	return data, nil
}

func (s *Store) readResponse(id validatedSessionID, digest string, seq int64) ([]EventEnvelope, error) {
	root, err := s.digestDirectory(id, "responses", false)
	if err != nil {
		return nil, ErrHistoryChanged
	}
	defer func() { _ = root.Close() }()
	data, err := readDigestFile(root, digest, maxResponseBytes)
	if err != nil {
		return nil, ErrHistoryChanged
	}
	var events []EventEnvelope
	if json.Unmarshal(data, &events) != nil || len(events) == 0 || events[0].Type != "chat.prompt" || events[0].Seq != seq {
		return nil, ErrHistoryChanged
	}
	for i, ev := range events {
		if ev.SessionID != string(id) || (i > 0 && ev.Seq <= events[i-1].Seq) {
			return nil, ErrHistoryChanged
		}
	}
	return events, nil
}

func (s *Store) SelectResponse(ctx context.Context, target ResponseTarget) (EventEnvelope, error) {
	id, err := parseSessionID(target.SessionID)
	if err != nil || string(id) != target.SessionID {
		return EventEnvelope{}, ErrHistoryChanged
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sum, err := s.reviewedHistoryLocked(target.SessionID, &target.PromptReplacement)
	if err != nil {
		return EventEnvelope{}, err
	}
	events, err := s.readSessionEventsLocked(id, 0)
	if err != nil {
		return EventEnvelope{}, err
	}
	prefix, err := priorTurns(events, &target.PromptReplacement)
	if err != nil {
		return EventEnvelope{}, err
	}
	tail := events[len(prefix):]
	restored, digest, err := s.exchangeResponse(ctx, id, target, tail)
	if err != nil {
		return EventEnvelope{}, err
	}
	epoch := sum.Epoch + 1
	for i := range restored {
		if restored[i].Type == "chat.prompt" {
			restored[i].Restored = true
		}
	}
	restored[0].Epoch = epoch
	restored[len(restored)-1].Epoch = epoch
	next := slices.Concat(prefix, restored)
	if err = ctx.Err(); err != nil {
		s.sweepResponses(id, events)
		return EventEnvelope{}, err
	}
	if err = s.rewriteLocked(target.SessionID, next); err != nil {
		s.sweepResponses(id, events)
		return EventEnvelope{}, err
	}
	s.restoreEventsLocked(sum, next)
	sum.Epoch, sum.UpdatedAt = epoch, time.Now().UTC()
	s.refreshDerivedHistoryLocked(sum, next)
	if err = os.Remove(s.responseFile(id, digest)); err != nil {
		slog.Warn("remove restored response", "err", err)
	}
	return restored[0], nil
}

func (s *Store) exchangeResponse(ctx context.Context, id validatedSessionID, target ResponseTarget, tail []EventEnvelope) ([]EventEnvelope, string, error) {
	refs := tail[0].Responses
	if target.Index < 0 || target.Index >= len(refs) || refs[target.Index] == "" {
		return nil, "", ErrHistoryChanged
	}
	digest := refs[target.Index]
	restored, err := s.readResponse(id, digest, target.Seq)
	if err != nil {
		return nil, "", err
	}
	if !matchesReceiver(restored, target.Receiver) || !matchesReceiver(tail, target.Receiver) {
		return nil, "", ErrHistoryChanged
	}
	if err = ctx.Err(); err != nil {
		return nil, "", err
	}
	restored[0].Responses, err = s.archiveResponse(id, tail, target.Index)
	return restored, digest, err
}

func matchesReceiver(events []EventEnvelope, receiver string) bool {
	for _, ev := range events {
		if source := ev.BranchSource(); source != nil && source.Receiver != "" && source.Receiver != receiver {
			return false
		}
	}
	return true
}
