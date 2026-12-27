package sessionlog

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

const (
	maxPageEntries   = 5001
	minPageNameParts = 3
)

func (s *Store) Page(id string, before, epoch int64, limit int) ([]EventEnvelope, SessionSummary, error) {
	sid, err := parseSessionID(id)
	if err != nil || string(sid) != id || limit <= 0 || limit > maxPageEntries || before < 0 {
		return nil, SessionSummary{}, errors.New("invalid session page")
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if err := s.rewriteErrors[id]; err != nil {
		return nil, SessionSummary{}, err
	}
	sum := s.summaries[id]
	if epoch != 0 && (sum == nil || sum.Epoch != epoch) {
		return nil, SessionSummary{}, ErrHistoryChanged
	}
	if sum == nil {
		return nil, SessionSummary{}, nil
	}
	paths, err := s.pageShards(sid, before)
	if err != nil {
		return nil, SessionSummary{}, err
	}
	events, err := readBefore(paths, before, limit)
	return events, *sum, err
}

func readBefore(paths []string, before int64, limit int) ([]EventEnvelope, error) {
	out := make([]EventEnvelope, 0, limit)
	for i := len(paths) - 1; i >= 0 && len(out) < limit; i-- {
		events, readErr := pageShard(paths[i])
		if readErr != nil {
			return nil, readErr
		}
		for j := len(events) - 1; j >= 0 && len(out) < limit; j-- {
			ev := events[j]
			if (before > 0 && ev.Seq >= before) || strings.HasPrefix(ev.Type, "run.") {
				continue
			}
			out = append(out, ev)
			before = ev.Seq
		}
	}
	slices.Reverse(out)
	return out, nil
}

func pageShard(path string) ([]EventEnvelope, error) {
	if strings.HasSuffix(path, ".zst") {
		return readZstdShardFile(path)
	}
	return readShardFile(path)
}

func (s *Store) pageShards(id validatedSessionID, before int64) ([]string, error) {
	dir := filepath.Join(s.rootDir, string(id))
	active, err := listShardFiles(dir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	archived, err := s.archivedShardPaths(id)
	if err != nil {
		return nil, err
	}
	paths := slices.Concat(archived, active)
	if before == 0 {
		return paths, nil
	}
	return slices.DeleteFunc(paths, func(path string) bool {
		parts := strings.Split(filepath.Base(path), ".")
		if len(parts) < minPageNameParts {
			return false
		}
		number, err := strconv.ParseInt(parts[len(parts)-2], 10, 64)
		if strings.HasSuffix(path, ".zst") {
			number, err = strconv.ParseInt(parts[len(parts)-3], 10, 64)
		}
		return err == nil && number > 1 && (number-1)*int64(s.shardMaxEvents)+1 >= before
	}), nil
}
