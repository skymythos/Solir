package sessionlog

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
)

const (
	replayBufferSize        = 64 * 1024
	maximumReplayEventBytes = 4 * 1024 * 1024
)

// Replay reads events strictly after sinceSeq from both archived .jsonl.zst and active .jsonl shards.
func (s *Store) Replay(sessionID string, sinceSeq int64) ([]EventEnvelope, error) {
	sid, err := parseSessionID(sessionID)
	if err != nil {
		return nil, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	events, err := s.readSessionEventsLocked(sid, sinceSeq)
	return slices.DeleteFunc(events, func(e EventEnvelope) bool { return strings.HasPrefix(e.Type, "run.") }), err
}

func (s *Store) RunReceipt(sessionID, run string) (string, error) {
	sid, err := parseSessionID(sessionID)
	if err != nil {
		return "", err
	}
	if run == "" {
		return "", errors.New("missing execution identity")
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if err := s.rewriteErrors[sessionID]; err != nil {
		return "", err
	}
	h := s.threads[sessionID]
	if h == nil {
		return "", nil
	}
	for _, f := range []RunFact{h.Latest, h.Previous} {
		if f.ID == run && !f.Restored && f.AcceptedSeq >= h.First.Seq {
			return f.Status, nil
		}
	}
	events, err := s.readSessionEventsLocked(sid, max(0, h.First.Seq-1))
	if err != nil {
		return "", err
	}
	return receiptFromHistory(events, run)
}

func (s *Store) readSessionEventsLocked(sessionID validatedSessionID, sinceSeq int64) ([]EventEnvelope, error) {
	if err := s.rewriteErrors[string(sessionID)]; err != nil {
		return nil, err
	}
	out, err := s.readArchivedShardsLocked(sessionID, sinceSeq)
	if err != nil {
		return nil, err
	}

	sessionDir := filepath.Join(s.rootDir, string(sessionID))
	shards, err := listShardFiles(sessionDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return out, nil
		}
		return nil, err
	}
	for _, shard := range shards {
		evs, err := readShardFile(shard)
		if err != nil {
			return nil, err
		}
		out = appendAfterSeq(out, evs, sinceSeq)
	}
	return out, nil
}

func (s *Store) rebuildIndex() error {
	entries, err := os.ReadDir(s.rootDir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		if err := s.rebuildSessionDir(entry.Name()); err != nil {
			return fmt.Errorf("restore session %s: %w", entry.Name(), err)
		}
	}
	return nil
}

func (s *Store) rebuildSessionDir(id string) error {
	if err := s.finishRewriteLocked(id); err != nil {
		return err
	}
	events, err := s.readSessionEventsLocked(validatedSessionID(id), 0)
	if err != nil {
		return err
	}
	var sum SessionSummary
	raw, readErr := os.ReadFile(filepath.Join(s.rootDir, id, "summary.json"))
	if readErr != nil || json.Unmarshal(raw, &sum) != nil || sum.ID != id {
		if len(events) == 0 {
			return nil
		}
		sum = SessionSummary{ID: id, Title: id, CLI: "auto", Epoch: events[0].Epoch, CreatedAt: events[0].CreatedAt}
	}
	if len(events) > 0 && (events[len(events)-1].Seq > sum.LastSeq || events[len(events)-1].Epoch > sum.Epoch) {
		sum.Epoch = max(sum.Epoch, events[len(events)-1].Epoch)
		sum.UpdatedAt = events[len(events)-1].CreatedAt
	}
	s.restoreEventsLocked(&sum, events)
	s.sweepResponses(validatedSessionID(id), events)
	s.summaries[id] = &sum
	return nil
}

func (s *Store) restoreEventsLocked(sum *SessionSummary, events []EventEnvelope) {
	delete(s.idemIndex, sum.ID)
	delete(s.threads, sum.ID)
	sum.EventCount = 0
	sum.PendingApproval = false
	sum.LastSeq = 0
	for _, ev := range events {
		if !strings.HasPrefix(ev.Type, "run.") {
			sum.EventCount++
		}
		s.recordIdempotencyLocked(sum.ID, ev)
		sum.LastSeq = max(sum.LastSeq, ev.Seq)
		updateApprovalFlag(sum, ev.Type)
	}
}

func listShardFiles(sessionDir string) ([]string, error) {
	entries, err := os.ReadDir(sessionDir)
	if err != nil {
		return nil, err
	}
	type numbered struct {
		num  int
		path string
	}
	var items []numbered
	for _, e := range entries {
		name := e.Name()
		if !strings.HasPrefix(name, "events.") || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		mid := strings.TrimSuffix(strings.TrimPrefix(name, "events."), ".jsonl")
		n, err := strconv.Atoi(mid)
		if err != nil {
			continue
		}
		items = append(items, numbered{num: n, path: filepath.Join(sessionDir, name)})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].num < items[j].num })
	out := make([]string, len(items))
	for i, it := range items {
		out[i] = it.path
	}
	return out, nil
}

func readShardFile(path string) ([]EventEnvelope, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	return scanEvents(f)
}

func scanEvents(reader io.Reader) ([]EventEnvelope, error) {
	out := make([]EventEnvelope, 0)
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, replayBufferSize), maximumReplayEventBytes)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var ev EventEnvelope
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			continue // Tolerate torn final line on hard crash
		}
		out = append(out, ev)
	}
	return out, scanner.Err()
}

func receiptFromHistory(events []EventEnvelope, run string) (string, error) {
	var status string
	for _, event := range slices.Backward(events) {
		if event.Run == nil || event.Run.ID != run {
			continue
		}
		if event.Restored {
			return "", nil
		}
		if status == "" {
			status = event.Run.Status
		}
		if event.Run.Status == RunAccepted {
			return status, nil
		}
	}
	return "", nil
}
