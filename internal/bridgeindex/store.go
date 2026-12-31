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

const indexOpenLimit = 3 * time.Second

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

func WithLazyOpen() Option {
	return func(s *Store) {
		s.lazy = true
	}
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
	db, err := bbolt.Open(s.dbPath, 0o600, &bbolt.Options{Timeout: indexOpenLimit})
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
		bucketRepairReceipts,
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
