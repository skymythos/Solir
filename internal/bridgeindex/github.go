package bridgeindex

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"go.etcd.io/bbolt"
)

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

func prRefKey(sessionID, prURL string) string {
	return strings.TrimSpace(sessionID) + "|" + strings.TrimSpace(prURL)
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
	out, err := s.scanPRRefs(func(PRSessionRef) bool { return true })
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
	target := strings.TrimSpace(prURL)
	return s.scanPRRefs(func(ref PRSessionRef) bool { return ref.PRURL == target })
}

func (s *Store) scanPRRefs(matches func(PRSessionRef) bool) ([]PRSessionRef, error) {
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
			if err := json.Unmarshal(v, &ref); err == nil && matches(ref) {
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
