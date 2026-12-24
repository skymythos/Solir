package sessionlog

import (
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
)

const maxResponseArchive = 128 << 20
const maxResponseFiles = 512

func (s *Store) responseInventory(id validatedSessionID) (map[string]int64, error) {
	dir := filepath.Join(s.rootDir, string(id), "responses")
	info, err := os.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, ErrHistoryChanged
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	sizes := make(map[string]int64)
	for _, entry := range entries {
		if !validDigest(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, ErrHistoryChanged
		}
		sizes[entry.Name()] = info.Size()
	}
	return sizes, nil
}
func (s *Store) responseCapacity(id validatedSessionID, outgoing string, size int) error {
	files, err := s.responseInventory(id)
	if err != nil {
		return err
	}
	delete(files, outgoing)
	bytes := int64(size)
	for _, stored := range files {
		if stored < 0 || stored > maxResponseBytes {
			return ErrHistoryChanged
		}
		bytes += stored
	}
	if bytes > maxResponseArchive || len(files) >= maxResponseFiles {
		return errors.New("response archive limit reached")
	}
	return nil
}

type responseRef struct {
	digest string
	seq    int64
}

func collectResponseRefs(events []EventEnvelope, pending []responseRef) []responseRef {
	for _, ev := range events {
		for _, digest := range ev.Responses {
			if digest != "" {
				pending = append(pending, responseRef{digest: digest, seq: ev.Seq})
			}
		}
	}
	return pending
}

func (s *Store) retainedResponses(id validatedSessionID, events []EventEnvelope, files map[string]int64) error {
	pending := collectResponseRefs(events, nil)
	for len(pending) > 0 {
		for _, item := range pending {
			if _, exists := files[item.digest]; !exists {
				return ErrHistoryChanged
			}
			delete(files, item.digest)
		}
		if len(files) == 0 {
			return nil
		}
		var nested []responseRef
		for _, item := range pending {
			tail, err := s.readResponse(id, item.digest, item.seq)
			if err != nil {
				return err
			}
			nested = collectResponseRefs(tail, nested)
		}
		pending = nested
	}
	return nil
}

func (s *Store) sweepResponses(id validatedSessionID, events []EventEnvelope) {
	if s.rewriteErrors[string(id)] != nil {
		return
	}
	files, err := s.responseInventory(id)
	if err == nil && len(files) > 0 {
		err = s.retainedResponses(id, events, files)
	}
	if err != nil {
		slog.Warn("unable to check saved replies", "err", err)
		return
	}
	for digest := range files {
		if err := os.Remove(s.responseFile(id, digest)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			slog.Warn("unable to discard unused reply", "err", err)
		}
	}
}
