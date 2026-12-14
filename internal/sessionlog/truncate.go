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
	if err := rewritePrimaryShardAtomic(sessionDir, retained); err != nil {
		return SessionSummary{}, err
	}
	if err := removeSupersededSessionFiles(sessionDir, filepath.Join(s.archiveDir, sidStr)); err != nil {
		return SessionSummary{}, err
	}

	applyTruncatedStateLocked(s, sidStr, sum, retained)
	if err := writeAtomicJSON(filepath.Join(sessionDir, "summary.json"), sum); err != nil {
		return SessionSummary{}, err
	}
	if err := s.replaceSessionIndexLocked(sum, retained); err != nil {
		return SessionSummary{}, err
	}
	return *sum, nil
}

func retainEventsUpToSeq(events []EventEnvelope, upToSeq int64) []EventEnvelope {
	retained := make([]EventEnvelope, 0, len(events))
	for _, ev := range events {
		if ev.Seq <= upToSeq {
			retained = append(retained, ev)
		}
	}
	return retained
}

func rewritePrimaryShardAtomic(sessionDir string, events []EventEnvelope) error {
	targetPath := filepath.Join(sessionDir, "events.0001.jsonl")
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
	return nil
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
	if rmErr := os.Remove(filepath.Join(sessionDir, "snapshot.json")); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
		return rmErr
	}
	return os.RemoveAll(archDir)
}

func applyTruncatedStateLocked(s *Store, sid string, sum *SessionSummary, retained []EventEnvelope) {
	var lastSeq int64
	pendingApproval := false
	idem := make(map[string]EventEnvelope)
	for _, ev := range retained {
		if ev.Seq > lastSeq {
			lastSeq = ev.Seq
		}
		if ev.IdempotencyKey != "" {
			idem[ev.IdempotencyKey] = ev
		}
		switch ev.Type {
		case "approval.requested":
			pendingApproval = true
		case "approval.resolved":
			pendingApproval = false
		}
	}
	sum.LastSeq = lastSeq
	sum.EventCount = len(retained)
	sum.PendingApproval = pendingApproval
	sum.Archived = false
	sum.UpdatedAt = time.Now().UTC()
	if len(idem) == 0 {
		delete(s.idemIndex, sid)
		return
	}
	s.idemIndex[sid] = idem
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
