package sessionlog

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/klauspost/compress/zstd"
	bolt "go.etcd.io/bbolt"
	bolterrors "go.etcd.io/bbolt/errors"
)

const (
	maxTitleTokens       = 64
	maxBlockBodyTokens   = 256
	maxSessionBodyTokens = 4096
	maxExtractBodyBytes  = 16 * 1024
	maxSnippetRunes      = 180
)

var (
	bucketSummaries  = []byte("summaries")
	bucketCursors    = []byte("cursors")
	bucketTerms      = []byte("terms")
	bucketTitleTerms = []byte("title_terms")
	bucketBodyTerms  = []byte("body_terms")
)

var allDerivedBuckets = [][]byte{
	bucketSummaries,
	bucketCursors,
	bucketTerms,
	bucketTitleTerms,
	bucketBodyTerms,
}

type SessionSnapshot struct {
	SessionID string          `json:"sessionId"`
	Epoch     int64           `json:"epoch"`
	LastSeq   int64           `json:"lastSeq"`
	State     json.RawMessage `json:"state"`
	CreatedAt time.Time       `json:"createdAt"`
}

type SearchHit struct {
	Summary SessionSummary
	Snippet string
}

func (s *Store) DerivedIndexPath() string {
	return s.indexPath
}

func (s *Store) ensureIndexDBLocked() (*bolt.DB, error) {
	if s.indexDB != nil {
		return s.indexDB, nil
	}
	if err := os.MkdirAll(filepath.Dir(s.indexPath), 0o700); err != nil {
		return nil, err
	}
	db, err := bolt.Open(s.indexPath, 0o600, &bolt.Options{Timeout: 2 * time.Second})
	if err != nil {
		return nil, err
	}
	s.indexDB = db
	return db, nil
}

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

func (s *Store) RebuildDerivedIndex() error {
	s.mu.RLock()
	defer s.mu.RUnlock()

	s.indexMu.Lock()
	defer s.indexMu.Unlock()

	db, err := s.ensureIndexDBLocked()
	if err != nil {
		return err
	}
	return db.Update(func(tx *bolt.Tx) error {
		if err := resetDerivedBuckets(tx); err != nil {
			return err
		}
		for _, sum := range s.summaries {
			if err := putSummaryTx(tx, sum); err != nil {
				return err
			}
			bodyTokens := s.collectSessionBodyTokensLocked(sum.ID)
			if err := indexBodyTokensTx(tx, sum.ID, bodyTokens); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) collectSessionBodyTokensLocked(sessionID string) []string {
	sid := validatedSessionID(sessionID)
	var allTokens []string
	seen := make(map[string]struct{})
	appendEvents := func(evs []EventEnvelope) {
		for _, ev := range evs {
			for _, tok := range extractEventBodyTokens(ev) {
				if len(allTokens) >= maxSessionBodyTokens {
					return
				}
				if _, exists := seen[tok]; exists {
					continue
				}
				seen[tok] = struct{}{}
				allTokens = append(allTokens, tok)
			}
		}
	}
	if archived, err := s.readArchivedShardsLocked(sid, 0); err == nil {
		appendEvents(archived)
	}
	shards, err := listShardFiles(filepath.Join(s.rootDir, sessionID))
	if err != nil {
		return allTokens
	}
	for _, shard := range shards {
		if len(allTokens) >= maxSessionBodyTokens {
			break
		}
		if evs, readErr := readShardFile(shard); readErr == nil {
			appendEvents(evs)
		}
	}
	return allTokens
}

func (s *Store) syncSingleSummaryToBboltLocked(sum *SessionSummary) error {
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
		return putSummaryTx(tx, sum)
	})
}

func (s *Store) syncEventToBboltLocked(sum *SessionSummary, env EventEnvelope) error {
	bodyTokens := extractEventBodyTokens(env)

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
		return indexBodyTokensTx(tx, sum.ID, bodyTokens)
	})
}

func (s *Store) SearchSessions(query string) ([]SessionSummary, error) {
	tokens := tokenize(query)
	if len(tokens) == 0 {
		return s.ListSummaries(), nil
	}
	s.indexMu.Lock()
	defer s.indexMu.Unlock()

	db, err := s.ensureIndexDBLocked()
	if err != nil {
		return nil, err
	}

	var matched []SessionSummary
	err = db.View(func(tx *bolt.Tx) error {
		sumBucket := tx.Bucket(bucketSummaries)
		termBucket := tx.Bucket(bucketTerms)
		if sumBucket == nil || termBucket == nil {
			return nil
		}
		for _, id := range intersectTokenIDs(termBucket, tokens) {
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
	sort.Slice(matched, func(i, j int) bool {
		if matched[i].UpdatedAt.Equal(matched[j].UpdatedAt) {
			return matched[i].ID < matched[j].ID
		}
		return matched[i].UpdatedAt.After(matched[j].UpdatedAt)
	})
	return matched, nil
}

func (s *Store) SearchSessionsWithSnippets(query string, limit int) ([]SearchHit, error) {
	summaries, err := s.SearchSessions(query)
	if err != nil {
		return nil, err
	}
	if limit > 0 && len(summaries) > limit {
		summaries = summaries[:limit]
	}
	tokens := tokenize(query)
	hits := make([]SearchHit, 0, len(summaries))
	for _, sum := range summaries {
		snippet := s.findSessionSnippet(sum, tokens)
		hits = append(hits, SearchHit{
			Summary: sum,
			Snippet: snippet,
		})
	}
	return hits, nil
}

func (s *Store) findSessionSnippet(sum SessionSummary, tokens []string) string {
	if len(tokens) == 0 {
		return sum.Title
	}
	events, err := s.Replay(sum.ID, 0)
	if err != nil {
		return sum.Title
	}
	for _, ev := range slices.Backward(events) {
		text := extractEnvelopeSearchText(ev)
		if text == "" {
			continue
		}
		if snippet, ok := extractMatchingSnippet(text, tokens); ok {
			return snippet
		}
	}
	return sum.Title
}

func extractMatchingSnippet(text string, tokens []string) (string, bool) {
	lower := strings.ToLower(text)
	matchIdx := -1
	for _, tok := range tokens {
		if idx := strings.Index(lower, tok); idx >= 0 && (matchIdx < 0 || idx < matchIdx) {
			matchIdx = idx
		}
	}
	if matchIdx < 0 {
		return "", false
	}
	start := max(matchIdx-40, 0)
	for start > 0 && !utf8.RuneStart(text[start]) {
		start--
	}
	sliced := strings.TrimSpace(text[start:])
	runes := []rune(sliced)
	if len(runes) > maxSnippetRunes {
		sliced = string(runes[:maxSnippetRunes]) + "..."
	}
	if start > 0 {
		sliced = "..." + sliced
	}
	return strings.Join(strings.Fields(sliced), " "), true
}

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
	if err := os.MkdirAll(destDir, 0o700); err != nil {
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
	if idxErr := s.syncSingleSummaryToBboltLocked(sum); idxErr != nil {
		slog.Warn("sync archived summary to derived index failed", "sessionId", id, "err", idxErr)
	}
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
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := writeCompressedZstdTemp(src, tmpPath); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, dstPath); err != nil {
		return err
	}
	committed = true
	return nil
}

func writeCompressedZstdTemp(src io.Reader, tmpPath string) error {
	dst, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	dstClosed := false
	defer func() {
		if !dstClosed {
			_ = dst.Close()
		}
	}()

	enc, err := zstd.NewWriter(dst)
	if err != nil {
		return err
	}
	encClosed := false
	defer func() {
		if !encClosed {
			_ = enc.Close()
		}
	}()

	if _, err := io.Copy(enc, src); err != nil {
		return err
	}
	encClosed = true
	if err := enc.Close(); err != nil {
		return err
	}
	dstClosed = true
	return dst.Close()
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
	for _, b := range allDerivedBuckets {
		if err := tx.DeleteBucket(b); err != nil && !errors.Is(err, bolterrors.ErrBucketNotFound) {
			return err
		}
		if _, err := tx.CreateBucket(b); err != nil {
			return err
		}
	}
	return nil
}

func ensureDerivedBuckets(tx *bolt.Tx) error {
	for _, b := range allDerivedBuckets {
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
	return syncTitleTermsTx(tx, sum)
}

func syncTitleTermsTx(tx *bolt.Tx, sum *SessionSummary) error {
	termBucket := tx.Bucket(bucketTerms)
	titleBucket := tx.Bucket(bucketTitleTerms)
	bodyBucket := tx.Bucket(bucketBodyTerms)

	newTitleTokens := tokenizeLimited(sum.Title+" "+sum.CLI+" "+sum.ID, maxTitleTokens)
	oldTitleTokens := readStringSlice(titleBucket, sum.ID)
	bodySet := sliceToSet(readStringSlice(bodyBucket, sum.ID))
	newSet := sliceToSet(newTitleTokens)

	for _, oldTok := range oldTitleTokens {
		if _, keepInTitle := newSet[oldTok]; keepInTitle {
			continue
		}
		if _, keepInBody := bodySet[oldTok]; keepInBody {
			continue
		}
		if err := removePosting(termBucket, oldTok, sum.ID); err != nil {
			return err
		}
	}
	for _, tok := range newTitleTokens {
		if err := addPosting(termBucket, tok, sum.ID); err != nil {
			return err
		}
	}
	return writeStringSlice(titleBucket, sum.ID, newTitleTokens)
}

func indexBodyTokensTx(tx *bolt.Tx, sessionID string, incoming []string) error {
	if len(incoming) == 0 {
		return nil
	}
	termBucket := tx.Bucket(bucketTerms)
	bodyBucket := tx.Bucket(bucketBodyTerms)
	existing := readStringSlice(bodyBucket, sessionID)
	if len(existing) >= maxSessionBodyTokens {
		return nil
	}
	existingSet := sliceToSet(existing)
	added := make([]string, 0, len(incoming))
	for _, tok := range incoming {
		if len(existing)+len(added) >= maxSessionBodyTokens {
			break
		}
		if _, exists := existingSet[tok]; exists {
			continue
		}
		existingSet[tok] = struct{}{}
		added = append(added, tok)
	}
	if len(added) == 0 {
		return nil
	}
	for _, tok := range added {
		if err := addPosting(termBucket, tok, sessionID); err != nil {
			return err
		}
	}
	return writeStringSlice(bodyBucket, sessionID, append(existing, added...))
}

func extractEventBodyTokens(ev EventEnvelope) []string {
	text := extractEnvelopeSearchText(ev)
	if text == "" {
		return nil
	}
	return tokenizeLimited(text, maxBlockBodyTokens)
}

func extractEnvelopeSearchText(ev EventEnvelope) string {
	if len(ev.Payload) == 0 {
		return ""
	}
	var payload map[string]any
	if err := json.Unmarshal(ev.Payload, &payload); err != nil {
		return ""
	}
	if offloaded, _ := payload["offloaded"].(bool); offloaded {
		return ""
	}
	var parts []string
	for _, key := range []string{"title", "content", "text", "command", "filePath"} {
		val, ok := payload[key].(string)
		if !ok {
			continue
		}
		trimmed := strings.TrimSpace(val)
		if trimmed != "" {
			parts = append(parts, trimmed)
		}
	}
	if len(parts) == 0 {
		return ""
	}
	joined := strings.Join(parts, " ")
	if len(joined) > maxExtractBodyBytes {
		return joined[:maxExtractBodyBytes]
	}
	return joined
}

func readStringSlice(b *bolt.Bucket, key string) []string {
	if b == nil {
		return nil
	}
	raw := b.Get([]byte(key))
	if len(raw) == 0 {
		return nil
	}
	var items []string
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil
	}
	return items
}

func writeStringSlice(b *bolt.Bucket, key string, items []string) error {
	raw, err := json.Marshal(items)
	if err != nil {
		return err
	}
	return b.Put([]byte(key), raw)
}

func sliceToSet(items []string) map[string]struct{} {
	set := make(map[string]struct{}, len(items))
	for _, it := range items {
		set[it] = struct{}{}
	}
	return set
}

func addPosting(b *bolt.Bucket, token, sessionID string) error {
	ids := readStringSlice(b, token)
	if slices.Contains(ids, sessionID) {
		return nil
	}
	ids = append(ids, sessionID)
	return writeStringSlice(b, token, ids)
}

func removePosting(b *bolt.Bucket, token, sessionID string) error {
	ids := readStringSlice(b, token)
	if len(ids) == 0 {
		return nil
	}
	next := make([]string, 0, len(ids))
	for _, id := range ids {
		if id != sessionID {
			next = append(next, id)
		}
	}
	if len(next) == 0 {
		return b.Delete([]byte(token))
	}
	return writeStringSlice(b, token, next)
}

func intersectTokenIDs(termBucket *bolt.Bucket, tokens []string) []string {
	var current map[string]struct{}
	for _, tok := range tokens {
		ids := readStringSlice(termBucket, tok)
		if len(ids) == 0 {
			return nil
		}
		current = intersectIDSet(current, ids)
		if len(current) == 0 {
			return nil
		}
	}
	out := make([]string, 0, len(current))
	for id := range current {
		out = append(out, id)
	}
	return out
}

func intersectIDSet(current map[string]struct{}, ids []string) map[string]struct{} {
	next := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if current == nil {
			next[id] = struct{}{}
			continue
		}
		if _, ok := current[id]; ok {
			next[id] = struct{}{}
		}
	}
	return next
}

func tokenize(text string) []string {
	return tokenizeLimited(text, 0)
}

func tokenizeLimited(text string, maxTokens int) []string {
	fields := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9') && r < 0x4e00
	})
	seen := make(map[string]struct{}, len(fields))
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if len(f) == 0 {
			continue
		}
		if _, ok := seen[f]; ok {
			continue
		}
		seen[f] = struct{}{}
		out = append(out, f)
		if maxTokens > 0 && len(out) >= maxTokens {
			break
		}
	}
	return out
}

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
	if err := os.MkdirAll(sessionDir, 0o700); err != nil {
		return SessionSummary{}, err
	}
	if err := writeAtomicJSON(filepath.Join(sessionDir, "summary.json"), sum); err != nil {
		return SessionSummary{}, err
	}
	if idxErr := s.syncSingleSummaryToBboltLocked(sum); idxErr != nil {
		slog.Warn("sync archive toggle to derived index failed", "sessionId", sessionID, "err", idxErr)
	}
	return *sum, nil
}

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
	return s.RebuildDerivedIndex()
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
