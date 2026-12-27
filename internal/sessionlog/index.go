package sessionlog

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	bolt "go.etcd.io/bbolt"
)

const indexOpenLimit = 2 * time.Second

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
	db, err := bolt.Open(s.indexPath, 0o600, &bolt.Options{Timeout: indexOpenLimit})
	if err != nil {
		return nil, err
	}
	s.indexDB = db
	return db, nil
}

func (s *Store) updateDerivedIndex(write func(*bolt.Tx) error) error {
	s.indexMu.Lock()
	defer s.indexMu.Unlock()

	db, err := s.ensureIndexDBLocked()
	if err != nil {
		return err
	}
	return db.Update(write)
}

func (s *Store) RebuildDerivedIndex() error {
	s.mu.RLock()
	defer s.mu.RUnlock()

	return s.updateDerivedIndex(func(tx *bolt.Tx) error {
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
	return s.writeSessionIndexLocked(sum, extractEventBodyTokens(env), indexBodyTokensTx)
}

func (s *Store) writeSessionIndexLocked(sum *SessionSummary, tokens []string, storeTokens func(*bolt.Tx, string, []string) error) error {
	return s.updateDerivedIndex(func(tx *bolt.Tx) error {
		if err := ensureDerivedBuckets(tx); err != nil {
			return err
		}
		if err := putSummaryTx(tx, sum); err != nil {
			return err
		}
		return storeTokens(tx, sum.ID, tokens)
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
