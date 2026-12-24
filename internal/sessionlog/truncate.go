package sessionlog

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	bolt "go.etcd.io/bbolt"

	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

func (s *Store) TruncateAfterSeq(sessionID string, upToSeq int64) (SessionSummary, error) {
	sid, err := parseSessionID(sessionID)
	if err != nil {
		return SessionSummary{}, err
	}
	if upToSeq < 0 {
		upToSeq = 0
	}
	sidStr := string(sid)

	s.mu.Lock()
	defer s.mu.Unlock()

	sum, ok := s.summaries[sidStr]
	if !ok {
		return SessionSummary{}, fmt.Errorf("session %s not found", sidStr)
	}

	allEvents, err := s.readSessionEventsLocked(sid, 0)
	if err != nil {
		return SessionSummary{}, err
	}
	retained := retainEventsUpToSeq(allEvents, upToSeq)

	sessionDir := filepath.Join(s.rootDir, sidStr)
	if err := os.MkdirAll(sessionDir, 0o700); err != nil {
		return SessionSummary{}, err
	}
	if err := s.rewriteLocked(sidStr, retained); err != nil {
		return SessionSummary{}, err
	}

	s.sweepResponses(sid, retained)
	s.restoreEventsLocked(sum, retained)
	sum.Epoch++
	sum.UpdatedAt = time.Now().UTC()
	if err := statefile.WriteJSON(filepath.Join(sessionDir, "summary.json"), sum); err != nil {
		return SessionSummary{}, err
	}
	if err := s.replaceSessionIndexLocked(sum, retained); err != nil {
		return SessionSummary{}, err
	}
	return *sum, nil
}

func retainEventsUpToSeq(events []EventEnvelope, upToSeq int64) []EventEnvelope {
	retained := make([]EventEnvelope, 0, len(events))
	var last *RunFact
	for _, ev := range events {
		if ev.Seq > upToSeq {
			if last == nil || last.Status != "accepted" && last.Status != "running" {
				break
			}
			if ev.Run == nil || ev.Run.ID != last.ID || ev.Run.Status == "running" {
				ev = EventEnvelope{SessionID: ev.SessionID, Epoch: ev.Epoch, Seq: ev.Seq, CreatedAt: ev.CreatedAt, Type: "run.stopped", Run: &RunFact{ID: last.ID, Status: "stopped"}}
			}
			return append(retained, ev)
		}
		if ev.Run != nil {
			last = ev.Run
		}
		retained = append(retained, ev)
	}
	return retained
}

func (s *Store) rewriteLocked(id string, events []EventEnvelope) error {
	targetPath := filepath.Join(s.rootDir, id, "rewrite.pending")
	tmpPath := targetPath + ".tmp"
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := writeEnvelopesJSONL(tmpPath, events); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return err
	}
	committed = true
	err := s.finishRewriteLocked(id)
	if err != nil {
		if s.rewriteErrors == nil {
			s.rewriteErrors = make(map[string]error)
		}
		s.rewriteErrors[id] = fmt.Errorf("finish history rewrite on restart: %w", err)
	}
	return err
}

func writeEnvelopesJSONL(path string, events []EventEnvelope) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	closed := false
	defer func() {
		if !closed {
			_ = f.Close()
		}
	}()

	w := bufio.NewWriter(f)
	for _, ev := range events {
		line, mErr := json.Marshal(ev)
		if mErr != nil {
			return mErr
		}
		if _, wErr := w.Write(line); wErr != nil {
			return wErr
		}
		if wErr := w.WriteByte('\n'); wErr != nil {
			return wErr
		}
	}
	if err := w.Flush(); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	closed = true
	return f.Close()
}

func removeSupersededSessionFiles(sessionDir, archDir string) error {
	shards, err := listShardFiles(sessionDir)
	if err != nil {
		return err
	}
	for _, shard := range shards {
		if filepath.Base(shard) == "events.0001.jsonl" {
			continue
		}
		if rmErr := os.Remove(shard); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			return rmErr
		}
	}
	return os.RemoveAll(archDir)
}

func (s *Store) replaceSessionIndexLocked(sum *SessionSummary, retained []EventEnvelope) error {
	bodyTokens := collectEventsBodyTokens(retained)

	s.indexMu.Lock()
	defer s.indexMu.Unlock()

	db, err := s.ensureIndexDBLocked()
	if err != nil {
		return err
	}
	return db.Update(func(tx *bolt.Tx) error {
		if err := ensureDerivedBuckets(tx); err != nil {
			return err
		}
		if err := putSummaryTx(tx, sum); err != nil {
			return err
		}
		return replaceBodyTokensTx(tx, sum.ID, bodyTokens)
	})
}

func collectEventsBodyTokens(events []EventEnvelope) []string {
	var out []string
	seen := make(map[string]struct{})
	for _, ev := range events {
		for _, tok := range extractEventBodyTokens(ev) {
			if len(out) >= maxSessionBodyTokens {
				return out
			}
			if _, exists := seen[tok]; exists {
				continue
			}
			seen[tok] = struct{}{}
			out = append(out, tok)
		}
	}
	return out
}

func replaceBodyTokensTx(tx *bolt.Tx, sessionID string, nextTokens []string) error {
	termBucket := tx.Bucket(bucketTerms)
	titleBucket := tx.Bucket(bucketTitleTerms)
	bodyBucket := tx.Bucket(bucketBodyTerms)

	oldBodyTokens := readStringSlice(bodyBucket, sessionID)
	titleSet := sliceToSet(readStringSlice(titleBucket, sessionID))
	nextSet := sliceToSet(nextTokens)

	for _, oldTok := range oldBodyTokens {
		if _, keepInBody := nextSet[oldTok]; keepInBody {
			continue
		}
		if _, keepInTitle := titleSet[oldTok]; keepInTitle {
			continue
		}
		if err := removePosting(termBucket, oldTok, sessionID); err != nil {
			return err
		}
	}
	for _, tok := range nextTokens {
		if err := addPosting(termBucket, tok, sessionID); err != nil {
			return err
		}
	}
	return writeStringSlice(bodyBucket, sessionID, nextTokens)
}
