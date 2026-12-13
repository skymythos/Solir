package bridgeindex

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"go.etcd.io/bbolt"
)

const (
	dedupeTTL          = 10 * time.Minute
	maxDedupeEntries   = 1000
	observationTTL     = 30 * 24 * time.Hour
	maxObservations    = 200
	bucketIMRoutes     = "im_routes"
	bucketNotifOrigins = "im_notification_origins"
	bucketInboundDedup = "im_inbound_dedupe"
	bucketCardNonces   = "card_nonces"
	bucketPRRefs       = "github_pr_refs"
	bucketObservations = "github_observations"
)

var (
	ErrNonceNotFound = errors.New("card nonce not found")
	ErrNonceConsumed = errors.New("card nonce already consumed")
	ErrNonceExpired  = errors.New("card nonce expired")
	ErrNonceActor    = errors.New("card nonce actor mismatch")
)

type Option func(*Store)

func WithClock(clock func() time.Time) Option {
	return func(s *Store) {
		if clock != nil {
			s.now = clock
		}
	}
}

func WithLazyOpen() Option {
	return func(s *Store) {
		s.lazy = true
	}
}

type IMRoute struct {
	PluginID        string `json:"pluginId"`
	ChatID          string `json:"chatId"`
	ThreadID        string `json:"threadId,omitempty"`
	SessionID       string `json:"sessionId"`
	ProjectID       string `json:"projectId,omitempty"`
	OwnerID         string `json:"ownerId,omitempty"`
	UpdatedAtUnixMs int64  `json:"updatedAtUnixMs"`
}

type NotificationOrigin struct {
	PluginID        string `json:"pluginId"`
	ChatID          string `json:"chatId"`
	MessageID       string `json:"messageId"`
	SessionID       string `json:"sessionId"`
	PRURL           string `json:"prUrl,omitempty"`
	OwnerID         string `json:"ownerId,omitempty"`
	CreatedAtUnixMs int64  `json:"createdAtUnixMs"`
}

type CardNonce struct {
	Nonce           string `json:"nonce"`
	ApprovalID      string `json:"approvalId"`
	PluginID        string `json:"pluginId"`
	SessionID       string `json:"sessionId"`
	OwnerID         string `json:"ownerId,omitempty"`
	RiskTier        string `json:"riskTier"`
	ExpiresAtUnixMs int64  `json:"expiresAtUnixMs"`
	Consumed        bool   `json:"consumed"`
}

type PRSessionRef struct {
	SessionID        string `json:"sessionId"`
	PRURL            string `json:"prUrl"`
	Host             string `json:"host"`
	Owner            string `json:"owner"`
	Repo             string `json:"repo"`
	Number           int    `json:"number"`
	Pinned           bool   `json:"pinned"`
	Mode             string `json:"mode"`
	AttachedAtUnixMs int64  `json:"attachedAtUnixMs"`
}

type GitHubObservation struct {
	Key              string `json:"key"`
	Signature        string `json:"signature"`
	HeadSHA          string `json:"headSha"`
	MergeState       string `json:"mergeState"`
	ChecksJSON       string `json:"checksJson,omitempty"`
	ThreadsCursor    string `json:"threadsCursor,omitempty"`
	ObservedAtUnixMs int64  `json:"observedAtUnixMs"`
}

type Store struct {
	mu     sync.Mutex
	dbPath string
	lazy   bool
	db     *bbolt.DB
	now    func() time.Time
}

func Open(solirHome string, opts ...Option) (*Store, error) {
	home := strings.TrimSpace(solirHome)
	if home == "" {
		return nil, errors.New("solir home directory is required")
	}
	indexDir := filepath.Join(home, "index")
	if err := os.MkdirAll(indexDir, 0o700); err != nil {
		return nil, fmt.Errorf("create index dir: %w", err)
	}
	store := &Store{
		dbPath: filepath.Join(indexDir, "plugins.bbolt"),
		now:    time.Now,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(store)
		}
	}
	if store.lazy {
		return store, nil
	}
	if err := store.ensureOpen(); err != nil {
		return nil, err
	}
	return store, nil
}

func (s *Store) ensureOpen() error {
	if s == nil {
		return errors.New("bridge index store is nil")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		return nil
	}
	db, err := bbolt.Open(s.dbPath, 0o600, &bbolt.Options{Timeout: 3 * time.Second})
	if err != nil {
		return fmt.Errorf("open plugins index: %w", err)
	}
	if err := ensureAllBuckets(db); err != nil {
		if cErr := db.Close(); cErr != nil {
			return fmt.Errorf("init buckets: %w (close: %w)", err, cErr)
		}
		return err
	}
	s.db = db
	return nil
}

func ensureAllBuckets(db *bbolt.DB) error {
	buckets := []string{
		bucketIMRoutes,
		bucketNotifOrigins,
		bucketInboundDedup,
		bucketCardNonces,
		bucketPRRefs,
		bucketObservations,
	}
	return db.Update(func(tx *bbolt.Tx) error {
		for _, name := range buckets {
			if _, err := tx.CreateBucketIfNotExists([]byte(name)); err != nil {
				return fmt.Errorf("create bucket %s: %w", name, err)
			}
		}
		return nil
	})
}

func (s *Store) Close() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	db := s.db
	s.db = nil
	s.mu.Unlock()
	if db == nil {
		return nil
	}
	return db.Close()
}

func imRouteKey(pluginID, chatID, threadID string) string {
	pid := strings.TrimSpace(pluginID)
	cid := strings.TrimSpace(chatID)
	tid := strings.TrimSpace(threadID)
	if tid == "" {
		return pid + ":" + cid
	}
	return pid + ":" + cid + ":" + tid
}

func notifOriginKey(pluginID, chatID, messageID string) string {
	return strings.TrimSpace(pluginID) + ":" + strings.TrimSpace(chatID) + ":" + strings.TrimSpace(messageID)
}

func dedupeKey(pluginID, messageID string) string {
	return strings.TrimSpace(pluginID) + ":" + strings.TrimSpace(messageID)
}

func prRefKey(sessionID, prURL string) string {
	return strings.TrimSpace(sessionID) + "|" + strings.TrimSpace(prURL)
}

func (s *Store) PutIMRoute(route IMRoute) error {
	if strings.TrimSpace(route.PluginID) == "" || strings.TrimSpace(route.ChatID) == "" || strings.TrimSpace(route.SessionID) == "" {
		return errors.New("pluginId, chatId, and sessionId are required")
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	if route.UpdatedAtUnixMs == 0 {
		route.UpdatedAtUnixMs = s.now().UTC().UnixMilli()
	}
	key := imRouteKey(route.PluginID, route.ChatID, route.ThreadID)
	return putJSON(s.db, bucketIMRoutes, key, route)
}

func (s *Store) GetIMRoute(pluginID, chatID, threadID string) (IMRoute, bool, error) {
	if err := s.ensureOpen(); err != nil {
		return IMRoute{}, false, err
	}
	var out IMRoute
	ok, err := getJSON(s.db, bucketIMRoutes, imRouteKey(pluginID, chatID, threadID), &out)
	return out, ok, err
}

func (s *Store) GetIMRouteBySession(sessionID string) (IMRoute, bool, error) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return IMRoute{}, false, nil
	}
	if err := s.ensureOpen(); err != nil {
		return IMRoute{}, false, err
	}
	var best IMRoute
	var found bool
	err := s.db.View(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketIMRoutes))
		if b == nil {
			return nil
		}
		return b.ForEach(func(_, v []byte) error {
			var r IMRoute
			if uErr := json.Unmarshal(v, &r); uErr != nil || r.SessionID != sid {
				return nil
			}
			if !found || r.UpdatedAtUnixMs >= best.UpdatedAtUnixMs {
				best = r
				found = true
			}
			return nil
		})
	})
	return best, found, err
}

func (s *Store) DeleteIMRoutesBySession(sessionID string) error {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return nil
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	return s.db.Update(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketIMRoutes))
		if b == nil {
			return nil
		}
		var keys [][]byte
		err := b.ForEach(func(k, v []byte) error {
			var r IMRoute
			if uErr := json.Unmarshal(v, &r); uErr == nil && r.SessionID == sid {
				keys = append(keys, slices.Clone(k))
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, k := range keys {
			if dErr := b.Delete(k); dErr != nil {
				return dErr
			}
		}
		return nil
	})
}

func (s *Store) PutNotificationOrigin(origin NotificationOrigin) error {
	if strings.TrimSpace(origin.PluginID) == "" || strings.TrimSpace(origin.ChatID) == "" || strings.TrimSpace(origin.MessageID) == "" || strings.TrimSpace(origin.SessionID) == "" {
		return errors.New("pluginId, chatId, messageId, and sessionId are required")
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	if origin.CreatedAtUnixMs == 0 {
		origin.CreatedAtUnixMs = s.now().UTC().UnixMilli()
	}
	key := notifOriginKey(origin.PluginID, origin.ChatID, origin.MessageID)
	return putJSON(s.db, bucketNotifOrigins, key, origin)
}

func (s *Store) GetNotificationOrigin(pluginID, chatID, messageID string) (NotificationOrigin, bool, error) {
	if err := s.ensureOpen(); err != nil {
		return NotificationOrigin{}, false, err
	}
	var out NotificationOrigin
	ok, err := getJSON(s.db, bucketNotifOrigins, notifOriginKey(pluginID, chatID, messageID), &out)
	return out, ok, err
}

type dedupeRecord struct {
	SeenAtUnixMs int64 `json:"seenAtUnixMs"`
}

func (s *Store) MarkInboundSeen(pluginID, messageID string) (bool, error) {
	key := dedupeKey(pluginID, messageID)
	if strings.TrimSpace(pluginID) == "" || strings.TrimSpace(messageID) == "" {
		return false, errors.New("pluginId and messageId are required")
	}
	if err := s.ensureOpen(); err != nil {
		return false, err
	}
	nowMs := s.now().UTC().UnixMilli()
	cutoffMs := s.now().UTC().Add(-dedupeTTL).UnixMilli()
	alreadySeen := false

	err := s.db.Update(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketInboundDedup))
		if b == nil {
			return errors.New("dedupe bucket missing")
		}
		pruneExpiredDedupeLocked(b, cutoffMs)
		if raw := b.Get([]byte(key)); raw != nil {
			alreadySeen = true
			return nil
		}
		raw, mErr := json.Marshal(dedupeRecord{SeenAtUnixMs: nowMs})
		if mErr != nil {
			return mErr
		}
		if pErr := b.Put([]byte(key), raw); pErr != nil {
			return pErr
		}
		return trimBucketToMax(b, maxDedupeEntries, decodeDedupeTimestamp)
	})
	return alreadySeen, err
}

func pruneExpiredDedupeLocked(b *bbolt.Bucket, cutoffMs int64) {
	var expired [][]byte
	_ = b.ForEach(func(k, v []byte) error {
		ts, ok := decodeDedupeTimestamp(v)
		if !ok || ts < cutoffMs {
			expired = append(expired, slices.Clone(k))
		}
		return nil
	})
	for _, k := range expired {
		_ = b.Delete(k)
	}
}

func decodeDedupeTimestamp(v []byte) (int64, bool) {
	var rec dedupeRecord
	if err := json.Unmarshal(v, &rec); err != nil {
		return 0, false
	}
	return rec.SeenAtUnixMs, true
}

func (s *Store) PutCardNonce(nonce CardNonce) error {
	if strings.TrimSpace(nonce.Nonce) == "" || strings.TrimSpace(nonce.SessionID) == "" {
		return errors.New("nonce and sessionId are required")
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	return putJSON(s.db, bucketCardNonces, strings.TrimSpace(nonce.Nonce), nonce)
}

func (s *Store) ConsumeCardNonce(nonce, actorID string) (CardNonce, error) {
	cleanNonce := strings.TrimSpace(nonce)
	if cleanNonce == "" {
		return CardNonce{}, ErrNonceNotFound
	}
	if err := s.ensureOpen(); err != nil {
		return CardNonce{}, err
	}
	nowMs := s.now().UTC().UnixMilli()
	var out CardNonce

	err := s.db.Update(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketCardNonces))
		if b == nil {
			return ErrNonceNotFound
		}
		raw := b.Get([]byte(cleanNonce))
		if raw == nil {
			return ErrNonceNotFound
		}
		if err := json.Unmarshal(raw, &out); err != nil {
			return err
		}
		if err := validateNonceState(out, actorID, nowMs); err != nil {
			return err
		}
		out.Consumed = true
		nextRaw, err := json.Marshal(out)
		if err != nil {
			return err
		}
		return b.Put([]byte(cleanNonce), nextRaw)
	})
	return out, err
}

func validateNonceState(rec CardNonce, actorID string, nowMs int64) error {
	if rec.Consumed {
		return ErrNonceConsumed
	}
	if rec.ExpiresAtUnixMs > 0 && nowMs > rec.ExpiresAtUnixMs {
		return ErrNonceExpired
	}
	if rec.OwnerID != "" && strings.TrimSpace(actorID) != rec.OwnerID {
		return ErrNonceActor
	}
	return nil
}

func (s *Store) PutPRSessionRef(ref PRSessionRef) error {
	if strings.TrimSpace(ref.SessionID) == "" || strings.TrimSpace(ref.PRURL) == "" {
		return errors.New("sessionId and prUrl are required")
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	if ref.AttachedAtUnixMs == 0 {
		ref.AttachedAtUnixMs = s.now().UTC().UnixMilli()
	}
	return putJSON(s.db, bucketPRRefs, prRefKey(ref.SessionID, ref.PRURL), ref)
}

func (s *Store) ListPRSessionRefs(sessionID string) ([]PRSessionRef, error) {
	if err := s.ensureOpen(); err != nil {
		return nil, err
	}
	prefix := []byte(strings.TrimSpace(sessionID) + "|")
	var out []PRSessionRef
	err := s.db.View(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketPRRefs))
		if b == nil {
			return nil
		}
		c := b.Cursor()
		for k, v := c.Seek(prefix); k != nil && strings.HasPrefix(string(k), string(prefix)); k, v = c.Next() {
			var ref PRSessionRef
			if err := json.Unmarshal(v, &ref); err == nil {
				out = append(out, ref)
			}
		}
		return nil
	})
	return out, err
}

func (s *Store) ListAllPRSessionRefs() ([]PRSessionRef, error) {
	if err := s.ensureOpen(); err != nil {
		return nil, err
	}
	var out []PRSessionRef
	err := s.db.View(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketPRRefs))
		if b == nil {
			return nil
		}
		return b.ForEach(func(_, v []byte) error {
			var ref PRSessionRef
			if err := json.Unmarshal(v, &ref); err == nil {
				out = append(out, ref)
			}
			return nil
		})
	})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(out, func(a, b PRSessionRef) int {
		if c := strings.Compare(a.SessionID, b.SessionID); c != 0 {
			return c
		}
		return strings.Compare(a.PRURL, b.PRURL)
	})
	return out, nil
}

func (s *Store) FindSessionsByPRURL(prURL string) ([]PRSessionRef, error) {
	if err := s.ensureOpen(); err != nil {
		return nil, err
	}
	target := strings.TrimSpace(prURL)
	var out []PRSessionRef
	err := s.db.View(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketPRRefs))
		if b == nil {
			return nil
		}
		return b.ForEach(func(_, v []byte) error {
			var ref PRSessionRef
			if err := json.Unmarshal(v, &ref); err == nil && ref.PRURL == target {
				out = append(out, ref)
			}
			return nil
		})
	})
	return out, err
}

func (s *Store) DeletePRSessionRef(sessionID, prURL string) error {
	if err := s.ensureOpen(); err != nil {
		return err
	}
	return s.db.Update(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketPRRefs))
		if b == nil {
			return nil
		}
		return b.Delete([]byte(prRefKey(sessionID, prURL)))
	})
}

func (s *Store) PutGitHubObservation(obs GitHubObservation) error {
	cleanKey := strings.TrimSpace(obs.Key)
	if cleanKey == "" {
		return errors.New("observation key is required")
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	if obs.ObservedAtUnixMs == 0 {
		obs.ObservedAtUnixMs = s.now().UTC().UnixMilli()
	}
	cutoffMs := s.now().UTC().Add(-observationTTL).UnixMilli()
	return s.db.Update(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketObservations))
		if b == nil {
			return errors.New("observations bucket missing")
		}
		pruneExpiredObservationsLocked(b, cutoffMs)
		raw, err := json.Marshal(obs)
		if err != nil {
			return err
		}
		if err := b.Put([]byte(cleanKey), raw); err != nil {
			return err
		}
		return trimBucketToMax(b, maxObservations, decodeObservationTimestamp)
	})
}

func (s *Store) GetGitHubObservation(key string) (GitHubObservation, bool, error) {
	if err := s.ensureOpen(); err != nil {
		return GitHubObservation{}, false, err
	}
	var out GitHubObservation
	ok, err := getJSON(s.db, bucketObservations, strings.TrimSpace(key), &out)
	return out, ok, err
}

func pruneExpiredObservationsLocked(b *bbolt.Bucket, cutoffMs int64) {
	var expired [][]byte
	_ = b.ForEach(func(k, v []byte) error {
		ts, ok := decodeObservationTimestamp(v)
		if !ok || ts < cutoffMs {
			expired = append(expired, slices.Clone(k))
		}
		return nil
	})
	for _, k := range expired {
		_ = b.Delete(k)
	}
}

func decodeObservationTimestamp(v []byte) (int64, bool) {
	var obs GitHubObservation
	if err := json.Unmarshal(v, &obs); err != nil {
		return 0, false
	}
	return obs.ObservedAtUnixMs, true
}

type bucketEntry struct {
	key []byte
	ts  int64
}

func trimBucketToMax(b *bbolt.Bucket, limit int, decodeTS func([]byte) (int64, bool)) error {
	if limit <= 0 || b.Stats().KeyN <= limit {
		return nil
	}
	var entries []bucketEntry
	err := b.ForEach(func(k, v []byte) error {
		ts, _ := decodeTS(v)
		entries = append(entries, bucketEntry{key: slices.Clone(k), ts: ts})
		return nil
	})
	if err != nil || len(entries) <= limit {
		return err
	}
	slices.SortFunc(entries, func(a, b bucketEntry) int {
		if a.ts < b.ts {
			return -1
		}
		if a.ts > b.ts {
			return 1
		}
		return 0
	})
	excess := len(entries) - limit
	for i := range excess {
		if delErr := b.Delete(entries[i].key); delErr != nil {
			return delErr
		}
	}
	return nil
}

func putJSON(db *bbolt.DB, bucketName, key string, val any) error {
	raw, err := json.Marshal(val)
	if err != nil {
		return err
	}
	return db.Update(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketName))
		if b == nil {
			return fmt.Errorf("bucket %s missing", bucketName)
		}
		return b.Put([]byte(key), raw)
	})
}

func getJSON(db *bbolt.DB, bucketName, key string, dst any) (bool, error) {
	var found bool
	err := db.View(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketName))
		if b == nil {
			return nil
		}
		raw := b.Get([]byte(key))
		if raw == nil {
			return nil
		}
		found = true
		return json.Unmarshal(raw, dst)
	})
	return found, err
}
