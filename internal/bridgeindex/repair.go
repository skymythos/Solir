package bridgeindex

import (
	"errors"

	"go.etcd.io/bbolt"
)

const bucketRepairReceipts = "github_repair_receipts"

func (s *Store) PRRepairRecorded(key string) (bool, error) {
	if err := s.ensureOpen(); err != nil {
		return false, err
	}
	var found bool
	err := s.db.View(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketRepairReceipts))
		if b == nil {
			return errors.New("repair receipts unavailable")
		}
		found = b.Get([]byte(key)) != nil
		return nil
	})
	return found, err
}

func (s *Store) ReservePRRepair(key, run string) error {
	if key == "" || run == "" {
		return errors.New("missing repair identity")
	}
	if err := s.ensureOpen(); err != nil {
		return err
	}
	return s.db.Update(func(tx *bbolt.Tx) error {
		b := tx.Bucket([]byte(bucketRepairReceipts))
		if b == nil || b.Get([]byte(key)) != nil {
			return errors.New("repair unavailable or already reserved")
		}
		return b.Put([]byte(key), []byte(run))
	})
}
