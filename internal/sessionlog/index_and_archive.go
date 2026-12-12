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
	"strings"
	"time"

	"github.com/klauspost/compress/zstd"
	bolt "go.etcd.io/bbolt"
)

var (
	bucketSummaries = []byte("summaries")
	bucketCursors   = []byte("cursors")
	bucketTerms     = []byte("terms")
)

// SessionSnapshot stores a periodic checkpoint in sessions/<id>/snapshot.json
// so long sessions hydrate from checkpoint + tail delta without replaying from seq 0.
type SessionSnapshot struct {
	SessionID string          `json:"sessionId"`
	Epoch     int64           `json:"epoch"`
	LastSeq   int64           `json:"lastSeq"`
	State     json.RawMessage `json:"state"`
	CreatedAt time.Time       `json:"createdAt"`
}

// DerivedIndexPath returns the rebuildable pure-Go bbolt file path.
func (s *Store) DerivedIndexPath() string {
	return s.indexPath
}

// WriteSnapshot atomically writes sessions/<id>/snapshot.json at the current cursor.
func (s *Store) WriteSnapshot(sessionID string, state json.RawMessage) (SessionSnapshot, error) {
	sid, err := parseSessionID(sessionID)
	if err != nil {
		return SessionSnapshot{}, err
	}
	sidStr := string(sid)
	s.mu.RLock()
	sum, ok := s.summaries[sidStr]
	if !ok {
		s.mu.RUnlock()
		return SessionSnapshot{}, fmt.Errorf("session %s not found", sidStr)
	}
	snap := SessionSnapshot{
		SessionID: sidStr,
		Epoch:     sum.Epoch,
		LastSeq:   sum.LastSeq,
		State:     state,
		CreatedAt: time.Now().UTC(),
	}
	s.mu.RUnlock()

	if len(snap.State) == 0 {
		snap.State = json.RawMessage(`{}`)
	}
	path := filepath.Join(s.rootDir, sidStr, "snapshot.json")
	if err := writeAtomicJSON(path, snap); err != nil {
		return SessionSnapshot{}, err
	}
	return snap, nil
}

// LoadFast loads snapshot.json (if present) and replays ONLY events strictly after snapshot.LastSeq.
func (s *Store) LoadFast(sessionID string) (*SessionSnapshot, []EventEnvelope, error) {
	sid, err := parseSessionID(sessionID)
	if err != nil {
		return nil, nil, err
	}
	sidStr := string(sid)
	snapPath := filepath.Join(s.rootDir, sidStr, "snapshot.json")
	var snap *SessionSnapshot
	var sinceSeq int64
	if raw, err := os.ReadFile(snapPath); err == nil {
		var parsed SessionSnapshot
		if json.Unmarshal(raw, &parsed) == nil && parsed.SessionID == sidStr {
			snap = &parsed
			sinceSeq = parsed.LastSeq
		}
	}
	delta, err := s.replayValidated(sid, sinceSeq)
	if err != nil {
		return nil, nil, err
	}
	return snap, delta, nil
}

// RebuildDerivedIndex regenerates the entire pure-Go bbolt KV & inverted index from sessions/.
func (s *Store) RebuildDerivedIndex() error {
	s.mu.RLock()
	defer s.mu.RUnlock()

	db, err := bolt.Open(s.indexPath, 0o600, &bolt.Options{Timeout: 2 * time.Second})
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()

	return db.Update(func(tx *bolt.Tx) error {
		if err := resetDerivedBuckets(tx); err != nil {
			return err
		}
		for _, sum := range s.summaries {
			if err := putSummaryTx(tx, sum); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) syncSingleSummaryToBboltLocked(sum *SessionSummary) error {
	db, err := bolt.Open(s.indexPath, 0o600, &bolt.Options{Timeout: 2 * time.Second})
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	return db.Update(func(tx *bolt.Tx) error {
		if err := ensureDerivedBuckets(tx); err != nil {
			return err
		}
		return putSummaryTx(tx, sum)
	})
}

// SearchSessions queries the pure-Go bbolt derived inverted index (instant sidebar filtering).
func (s *Store) SearchSessions(query string) ([]SessionSummary, error) {
	tokens := tokenize(query)
	if len(tokens) == 0 {
		return s.ListSummaries(), nil
	}
	db, err := bolt.Open(s.indexPath, 0o600, &bolt.Options{ReadOnly: true, Timeout: 2 * time.Second})
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()

	var matched []SessionSummary
	err = db.View(func(tx *bolt.Tx) error {
		sumBucket := tx.Bucket(bucketSummaries)
		termBucket := tx.Bucket(bucketTerms)
		if sumBucket == nil || termBucket == nil {
			return nil
		}
		ids := intersectTokenIDs(termBucket, tokens)
		for _, id := range ids {
			raw := sumBucket.Get([]byte(id))
			if len(raw) == 0 {
				continue
			}
			var sum SessionSummary
			if json.Unmarshal(raw, &sum) == nil {
				matched = append(matched, sum)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Slice(matched, func(i, j int) bool { return matched[i].UpdatedAt.After(matched[j].UpdatedAt) })
	return matched, nil
}

// ArchiveColdSessions compresses inactive JSONL shards older than `olderThan` (default 7 days)
// into `<home>/archive/<sessionId>/events.NNNN.jsonl.zst` using pure-Go Zstd.
func (s *Store) ArchiveColdSessions(olderThan time.Duration) ([]string, error) {
	if olderThan <= 0 {
		olderThan = 7 * 24 * time.Hour
	}
	cutoff := time.Now().UTC().Add(-olderThan)

	s.mu.Lock()
	defer s.mu.Unlock()

	var archived []string
	for id, sum := range s.summaries {
		if sum.UpdatedAt.After(cutoff) {
			continue
		}
		didArchive, err := s.archiveSessionLocked(id, sum)
		if err != nil {
			return archived, err
		}
		if didArchive {
			archived = append(archived, id)
		}
	}
	return archived, nil
}

func (s *Store) archiveSessionLocked(id string, sum *SessionSummary) (bool, error) {
	sessionDir := filepath.Join(s.rootDir, id)
	shards, err := listShardFiles(sessionDir)
	if err != nil || len(shards) == 0 {
		return false, nil
	}
	destDir := filepath.Join(s.archiveDir, id)
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return false, err
	}
	for _, shard := range shards {
		dst := filepath.Join(destDir, filepath.Base(shard)+".zst")
		if err := compressFileZstd(shard, dst); err != nil {
			return false, err
		}
		if err := os.Remove(shard); err != nil {
			return false, err
		}
	}
	sum.Archived = true
	if err := writeAtomicJSON(filepath.Join(sessionDir, "summary.json"), sum); err != nil {
		return false, err
	}
	_ = s.syncSingleSummaryToBboltLocked(sum)
	return true, nil
}

func (s *Store) readArchivedShardsLocked(sessionID validatedSessionID, sinceSeq int64) ([]EventEnvelope, error) {
	archDir := filepath.Join(s.archiveDir, string(sessionID))
	entries, err := os.ReadDir(archDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "events.") && strings.HasSuffix(e.Name(), ".jsonl.zst") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	var out []EventEnvelope
	for _, name := range names {
		evs, err := readZstdShardFile(filepath.Join(archDir, name))
		if err != nil {
			return nil, err
		}
		out = appendAfterSeq(out, evs, sinceSeq)
	}
	return out, nil
}

func appendAfterSeq(dst, src []EventEnvelope, sinceSeq int64) []EventEnvelope {
	for _, ev := range src {
		if ev.Seq > sinceSeq {
			dst = append(dst, ev)
		}
	}
	return dst
}

func compressFileZstd(srcPath, dstPath string) error {
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()

	tmpPath := dstPath + ".tmp"
	dst, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	enc, err := zstd.NewWriter(dst)
	if err != nil {
		_ = dst.Close()
		return err
	}
	if _, err := io.Copy(enc, src); err != nil {
		_ = enc.Close()
		_ = dst.Close()
		return err
	}
	if err := enc.Close(); err != nil {
		_ = dst.Close()
		return err
	}
	if err := dst.Close(); err != nil {
		return err
	}
	return os.Rename(tmpPath, dstPath)
}

func readZstdShardFile(path string) ([]EventEnvelope, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	dec, err := zstd.NewReader(f)
	if err != nil {
		return nil, err
	}
	defer dec.Close()

	var out []EventEnvelope
	scanner := bufio.NewScanner(dec)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var ev EventEnvelope
		if json.Unmarshal([]byte(line), &ev) == nil {
			out = append(out, ev)
		}
	}
	return out, scanner.Err()
}

func resetDerivedBuckets(tx *bolt.Tx) error {
	for _, b := range [][]byte{bucketSummaries, bucketCursors, bucketTerms} {
		_ = tx.DeleteBucket(b)
		if _, err := tx.CreateBucket(b); err != nil {
			return err
		}
	}
	return nil
}

func ensureDerivedBuckets(tx *bolt.Tx) error {
	for _, b := range [][]byte{bucketSummaries, bucketCursors, bucketTerms} {
		if _, err := tx.CreateBucketIfNotExists(b); err != nil {
			return err
		}
	}
	return nil
}

func putSummaryTx(tx *bolt.Tx, sum *SessionSummary) error {
	raw, err := json.Marshal(sum)
	if err != nil {
		return err
	}
	if err := tx.Bucket(bucketSummaries).Put([]byte(sum.ID), raw); err != nil {
		return err
	}
	cursor := fmt.Sprintf("%d:%d", sum.Epoch, sum.LastSeq)
	if err := tx.Bucket(bucketCursors).Put([]byte(sum.ID), []byte(cursor)); err != nil {
		return err
	}
	termBucket := tx.Bucket(bucketTerms)
	for _, tok := range tokenize(sum.Title + " " + sum.CLI + " " + sum.ID) {
		if err := addPosting(termBucket, tok, sum.ID); err != nil {
			return err
		}
	}
	return nil
}

func addPosting(b *bolt.Bucket, token, sessionID string) error {
	var ids []string
	if raw := b.Get([]byte(token)); len(raw) > 0 {
		_ = json.Unmarshal(raw, &ids)
	}
	if slices.Contains(ids, sessionID) {
		return nil
	}
	ids = append(ids, sessionID)
	raw, _ := json.Marshal(ids)
	return b.Put([]byte(token), raw)
}

func intersectTokenIDs(termBucket *bolt.Bucket, tokens []string) []string {
	var current map[string]struct{}
	for _, tok := range tokens {
		raw := termBucket.Get([]byte(tok))
		if len(raw) == 0 {
			return nil
		}
		var ids []string
		if json.Unmarshal(raw, &ids) != nil {
			return nil
		}
		next := make(map[string]struct{}, len(ids))
		for _, id := range ids {
			if current == nil {
				next[id] = struct{}{}
			} else if _, ok := current[id]; ok {
				next[id] = struct{}{}
			}
		}
		current = next
	}
	out := make([]string, 0, len(current))
	for id := range current {
		out = append(out, id)
	}
	return out
}

func tokenize(text string) []string {
	fields := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9') && r < 0x4e00
	})
	seen := make(map[string]struct{}, len(fields))
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if len(f) == 0 {
			continue
		}
		if _, ok := seen[f]; !ok {
			seen[f] = struct{}{}
			out = append(out, f)
		}
	}
	return out
}

// SetSessionArchived persists manual archive/restore state on a session summary and bbolt index.
func (s *Store) SetSessionArchived(sessionID string, archived bool) (SessionSummary, error) {
	sessionID = sanitizeID(sessionID)
	if sessionID == "" {
		return SessionSummary{}, errors.New("invalid sessionId")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	sum, ok := s.summaries[sessionID]
	if !ok {
		return SessionSummary{}, fmt.Errorf("session %s not found", sessionID)
	}
	sum.Archived = archived
	sum.UpdatedAt = time.Now().UTC()

	sessionDir := filepath.Join(s.rootDir, sessionID)
	if err := os.MkdirAll(sessionDir, 0o755); err != nil {
		return SessionSummary{}, err
	}
	if err := writeAtomicJSON(filepath.Join(sessionDir, "summary.json"), sum); err != nil {
		return SessionSummary{}, err
	}
	_ = s.syncSingleSummaryToBboltLocked(sum)
	return *sum, nil
}

// DeleteSession permanently deletes a session's shards, cold archive, and derived index entry.
func (s *Store) DeleteSession(sessionID string) error {
	sessionID = sanitizeID(sessionID)
	if sessionID == "" {
		return errors.New("invalid sessionId")
	}

	s.mu.Lock()
	delete(s.summaries, sessionID)
	delete(s.idemIndex, sessionID)
	sessionDir := filepath.Join(s.rootDir, sessionID)
	archDir := filepath.Join(s.archiveDir, sessionID)
	s.mu.Unlock()

	if err := os.RemoveAll(sessionDir); err != nil {
		return err
	}
	if err := os.RemoveAll(archDir); err != nil {
		return err
	}
	_ = s.RebuildDerivedIndex()
	return nil
}

func sanitizeUniqueSessionIDs(sessionIDs []string) []string {
	cleanIDs := make([]string, 0, len(sessionIDs))
	seen := make(map[string]struct{}, len(sessionIDs))
	for _, raw := range sessionIDs {
		sid := sanitizeID(raw)
		if sid == "" {
			continue
		}
		if _, exists := seen[sid]; exists {
			continue
		}
		seen[sid] = struct{}{}
		cleanIDs = append(cleanIDs, sid)
	}
	return cleanIDs
}

func (s *Store) DeleteSessions(sessionIDs []string) error {
	cleanIDs := sanitizeUniqueSessionIDs(sessionIDs)
	if len(cleanIDs) == 0 {
		return nil
	}

	type dirPair struct {
		sessionDir string
		archDir    string
	}
	dirs := make([]dirPair, 0, len(cleanIDs))

	s.mu.Lock()
	for _, sid := range cleanIDs {
		delete(s.summaries, sid)
		delete(s.idemIndex, sid)
		dirs = append(dirs, dirPair{
			sessionDir: filepath.Join(s.rootDir, sid),
			archDir:    filepath.Join(s.archiveDir, sid),
		})
	}
	s.mu.Unlock()

	var errs []error
	for _, d := range dirs {
		if err := os.RemoveAll(d.sessionDir); err != nil {
			errs = append(errs, err)
		}
		if err := os.RemoveAll(d.archDir); err != nil {
			errs = append(errs, err)
		}
	}
	if err := s.RebuildDerivedIndex(); err != nil {
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}
