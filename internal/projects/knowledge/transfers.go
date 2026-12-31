package knowledge

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const (
	minBatchLen   = 26
	maxBatchLen   = 64
	pendingPrefix = ".pending-"
	batchLifetime = 24 * time.Hour
)

func validBatch(id string) bool {
	if len(id) < minBatchLen || len(id) > maxBatchLen {
		return false
	}
	return strings.Trim(id, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") == ""
}

func validRevision(revision string) bool {
	batch, n, ok := strings.Cut(revision, "-")
	if !ok || !validBatch(batch) {
		return false
	}
	index, err := strconv.Atoi(n)
	return err == nil && index >= 0 && index < MaxFiles && strconv.Itoa(index) == n
}

func (s Inputs) pending(batch string) string {
	return filepath.Join(s.dir, pendingPrefix+batch)
}

func (s Inputs) prepare(files []Input, items catalog) (Result, error) {
	if err := validateBatch(files, items); err != nil {
		return Result{}, err
	}
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return Result{}, err
	}
	if err := s.prune(); err != nil {
		return Result{}, err
	}
	id := rand.Text()
	stage := s.pending(id)
	if err := os.Mkdir(stage, 0o700); err != nil {
		return Result{}, err
	}
	if err := statefile.WriteJSON(filepath.Join(stage, "manifest.json"), files); err != nil {
		return Result{}, errors.Join(err, os.RemoveAll(stage))
	}
	return Result{Batch: id}, nil
}

func (s Inputs) prune() error {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		id, ok := strings.CutPrefix(e.Name(), pendingPrefix)
		if !ok || !validBatch(id) || !e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			return err
		}
		if time.Since(info.ModTime()) > batchLifetime {
			if err := os.RemoveAll(s.pending(id)); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s Inputs) transfer(r Request) (Result, error) {
	stage := s.pending(r.Batch)
	if r.Action == Cancel {
		return Result{}, os.RemoveAll(stage)
	}
	data, err := os.ReadFile(filepath.Join(stage, "manifest.json"))
	if err != nil {
		return Result{}, err
	}
	var files []Input
	if err := json.Unmarshal(data, &files); err != nil {
		return Result{}, err
	}
	if r.Action == Append {
		return Result{Batch: r.Batch}, appendChunk(stage, files, r)
	}
	return s.publish(r.Batch, files)
}

func appendChunk(stage string, files []Input, r Request) (err error) {
	if int64(r.Index) >= int64(len(files)) || r.Offset < 0 || len(r.Content) > MaxChunk {
		return ErrBatch
	}
	size := files[r.Index].Size
	if int64(len(r.Content)) > size-r.Offset || len(r.Content) == 0 {
		return ErrBatch
	}
	root, err := os.OpenRoot(stage)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, root.Close()) }()
	f, err := root.OpenFile(strconv.FormatUint(uint64(r.Index), 10), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	if err := appendAt(f, r, size); err != nil {
		return errors.Join(err, f.Close())
	}
	return f.Close()
}

func appendAt(f *os.File, r Request, size int64) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != r.Offset {
		return ErrBatch
	}
	if _, err := f.Write(r.Content); err != nil {
		return err
	}
	if r.Offset+int64(len(r.Content)) == size {
		return f.Sync()
	}
	return nil
}

func completeFile(path string, size int64) error {
	if size == 0 {
		return statefile.Write(path, nil, 0o600)
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		return ErrBatch
	}
	return nil
}

func (s Inputs) publish(batch string, files []Input) (Result, error) {
	items, err := s.load()
	if err != nil {
		return Result{}, err
	}
	if err := validateBatch(files, items); err != nil {
		return Result{}, err
	}
	stage := s.pending(batch)
	for i, input := range files {
		if err := completeFile(filepath.Join(stage, strconv.Itoa(i)), input.Size); err != nil {
			return Result{}, err
		}
		input.Revision = fmt.Sprintf("%s-%d", batch, i)
		items[strings.ToLower(input.Path)] = input
	}
	saved := filepath.Join(s.dir, batch)
	if err := os.Remove(filepath.Join(stage, "manifest.json")); err != nil {
		return Result{}, err
	}
	if err := os.Rename(stage, saved); err != nil {
		return Result{}, err
	}
	if err := s.commit(items, files); err != nil {
		return Result{}, errors.Join(err, os.RemoveAll(saved))
	}
	return items.snapshot(), nil
}

func (s Inputs) remove(files []Input, items catalog) (Result, error) {
	if len(files) == 0 {
		return Result{}, ErrBatch
	}
	for _, item := range files {
		key := strings.ToLower(item.Path)
		if item.Revision == "" || items[key] != item {
			return Result{}, ErrConflict
		}
		delete(items, key)
	}
	if err := s.commit(items, files); err != nil {
		return Result{}, err
	}
	return items.snapshot(), nil
}

func (s Inputs) commit(items catalog, previous []Input) error {
	if err := statefile.WriteJSON(filepath.Join(s.dir, "index.json"), items); err != nil {
		return err
	}
	for _, old := range previous {
		if old.Revision != "" {
			s.retire(old.Revision)
		}
	}
	return nil
}

func (s Inputs) retire(revision string) {
	batch, file, _ := strings.Cut(revision, "-")
	dir := filepath.Join(s.dir, batch)
	if err := os.Remove(filepath.Join(dir, file)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		slog.Warn("remove superseded project input", "err", err)
	}
	entries, err := os.ReadDir(dir)
	if err == nil && len(entries) == 0 {
		if err := os.Remove(dir); err != nil {
			slog.Warn("remove empty project input batch", "err", err)
		}
	}
}
