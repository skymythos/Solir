package bridgeindex

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"go.etcd.io/bbolt"
)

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

func dedupeKey(pluginID, messageID string) string {
	return strings.TrimSpace(pluginID) + ":" + strings.TrimSpace(messageID)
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
