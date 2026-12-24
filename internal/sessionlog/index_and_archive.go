package sessionlog

import (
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

type SearchHit struct {
	BlockID  string
	EventSeq int64
	Summary  SessionSummary
	Snippet  string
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
			events, err := s.readSessionEventsLocked(validatedSessionID(sum.ID), 0)
			if err != nil {
				return err
			}
			bodyTokens := collectEventsBodyTokens(events)
			if err := indexBodyTokensTx(tx, sum.ID, bodyTokens); err != nil {
				return err
			}
		}
		return nil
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
	query = strings.ToLower(strings.TrimSpace(query))
	tokens := tokenize(query)
	hits := make([]SearchHit, 0, len(summaries))
	for _, sum := range summaries {
		hit := s.findSessionSnippet(sum, query, tokens)
		if hit.BlockID != "" || containsTerms(strings.ToLower(sum.Title), tokens) {
			hits = append(hits, hit)
		}
	}
	return hits, nil
}

func (s *Store) findSessionSnippet(sum SessionSummary, query string, tokens []string) SearchHit {
	hit := SearchHit{Summary: sum, Snippet: sum.Title}
	if len(tokens) == 0 {
		return hit
	}
	before := int64(0)
	for {
		events, _, err := s.Page(sum.ID, before, sum.Epoch, 200)
		if err != nil || len(events) == 0 {
			return hit
		}
		next, exact := findInPage(events, query, tokens, hit)
		if exact || len(events) < 200 {
			return next
		}
		hit = next
		before = events[0].Seq
	}
}

func containsTerms(lower string, tokens []string) bool {
	for _, term := range tokens {
		if !strings.Contains(lower, term) {
			return false
		}
	}
	return true
}

func findInPage(events []EventEnvelope, query string, tokens []string, hit SearchHit) (SearchHit, bool) {
	for _, ev := range slices.Backward(events) {
		if ev.BlockID == "" {
			continue
		}
		text := extractEnvelopeSearchText(ev)
		lower := strings.ToLower(text)
		match := strings.Index(lower, query)
		exact := match >= 0
		if !exact {
			if hit.BlockID != "" || !containsTerms(lower, tokens) {
				continue
			}
			match = strings.Index(lower, tokens[0])
		}
		hit.Snippet = matchingSnippet(text, utf8.RuneCountInString(lower[:match]))
		hit.BlockID = ev.BlockID
		hit.EventSeq = ev.Seq
		if exact {
			return hit, true
		}
	}
	return hit, false
}

func matchingSnippet(text string, match int) string {
	start := max(match-40, 0)
	runes := []rune(text)
	sliced := string(runes[start:min(len(runes), start+maxSnippetRunes)])
	if start+maxSnippetRunes < len(runes) {
		sliced += "..."
	}
	if start > 0 {
		sliced = "..." + sliced
	}
	return strings.Join(strings.Fields(sliced), " ")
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
		if sum.UpdatedAt.After(cutoff) || s.rewriteErrors[id] != nil {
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
		return false, err
	}
	destDir := filepath.Join(s.archiveDir, id)
	if err := os.MkdirAll(destDir, 0o700); err != nil {
		return false, err
	}
	for _, shard := range shards {
		name := strings.TrimPrefix(filepath.Base(shard), "events.")
		dst := filepath.Join(destDir, fmt.Sprintf("events.%020d.%s.zst", sum.LastSeq, name))
		if err := compressFileZstd(shard, dst); err != nil {
			return false, err
		}
		if err := os.Remove(shard); err != nil {
			return false, err
		}
	}
	return true, nil
}

func (s *Store) archivedShardPaths(sessionID validatedSessionID) ([]string, error) {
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
			names = append(names, filepath.Join(archDir, e.Name()))
		}
	}
	sort.Strings(names)
	return names, nil
}

func (s *Store) readArchivedShardsLocked(sessionID validatedSessionID, sinceSeq int64) ([]EventEnvelope, error) {
	names, err := s.archivedShardPaths(sessionID)
	if err != nil {
		return nil, err
	}
	var out []EventEnvelope
	for _, name := range names {
		evs, err := readZstdShardFile(name)
		if err != nil {
			return nil, err
		}
		out = appendAfterSeq(out, evs, sinceSeq)
	}
	return out, nil
}

func appendAfterSeq(dst, src []EventEnvelope, sinceSeq int64) []EventEnvelope {
	if len(dst) > 0 {
		sinceSeq = max(sinceSeq, dst[len(dst)-1].Seq)
	}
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

	return scanEvents(dec)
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

	s.mu.Lock()
	for _, sid := range cleanIDs {
		delete(s.summaries, sid)
		delete(s.idemIndex, sid)
		delete(s.threads, sid)
	}
	s.mu.Unlock()

	var errs []error
	for _, sid := range cleanIDs {
		for _, root := range []string{s.rootDir, s.archiveDir} {
			if err := os.RemoveAll(filepath.Join(root, sid)); err != nil {
				errs = append(errs, err)
			}
		}
	}
	if err := s.RebuildDerivedIndex(); err != nil {
		errs = append(errs, err)
	}
	return errors.Join(errs...)
}
