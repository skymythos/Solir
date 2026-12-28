package sessionlog

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/klauspost/compress/zstd"
	bolt "go.etcd.io/bbolt"
	bolterrors "go.etcd.io/bbolt/errors"
)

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
	out := make([]EventEnvelope, 0)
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
