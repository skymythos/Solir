package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	instanceLockFileName       = "solird.lock"
	instanceReclaimFileName    = ".solird.lock.reclaim"
	instanceLockHeartbeatTTL   = 30 * time.Second
	instanceReclaimStaleAfter  = 5 * time.Second
	maxInstanceLockAcquireTry  = 5
	maxInstanceLockRecordBytes = 64 << 10
)

var (
	ErrDaemonAlreadyRunning = errors.New("solird instance already running")
	ErrUnsafeLockPath       = errors.New("unsafe daemon instance lock path")

	currentProcessIncarnationNano = time.Now().UTC().UnixNano()
)

type InstanceLockRecord struct {
	PID               int    `json:"pid"`
	StartTimeUnixNano int64  `json:"start_time_unix_nano"`
	HostName          string `json:"host_name"`
	AcquiredAtUnix    int64  `json:"acquired_at_unix"`
	HeartbeatUnix     int64  `json:"heartbeat_unix"`
	SocketPath        string `json:"socket_path"`
}

type InstanceLock struct {
	mu       sync.Mutex
	path     string
	record   InstanceLockRecord
	released bool
}

func AcquireInstanceLock(solirHome, socketPath string) (*InstanceLock, error) {
	runDir, err := ensurePrivateLockDir(solirHome)
	if err != nil {
		return nil, err
	}
	lockPath := filepath.Join(runDir, instanceLockFileName)
	record, err := newLocalLockRecord(socketPath)
	if err != nil {
		return nil, err
	}
	payload, err := json.Marshal(record)
	if err != nil {
		return nil, fmt.Errorf("marshal instance lock: %w", err)
	}
	payload = append(payload, '\n')

	for attempt := 0; attempt < maxInstanceLockAcquireTry; attempt++ {
		if err := rejectSymlinkOrNonRegular(lockPath); err != nil {
			return nil, err
		}
		acquired, err := tryCreateInstanceLockFile(lockPath, payload)
		if err != nil {
			return nil, err
		}
		if acquired {
			return &InstanceLock{path: lockPath, record: record}, nil
		}
		if err := inspectOrReclaimExistingLock(runDir, lockPath, record.HostName); err != nil {
			return nil, err
		}
	}
	return nil, fmt.Errorf("%w: lock contention at %s", ErrDaemonAlreadyRunning, lockPath)
}

func (l *InstanceLock) Path() string {
	if l == nil {
		return ""
	}
	return l.path
}

func (l *InstanceLock) Record() InstanceLockRecord {
	if l == nil {
		return InstanceLockRecord{}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.record
}

func (l *InstanceLock) RefreshHeartbeat() error {
	if l == nil {
		return errors.New("instance lock is nil")
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.released {
		return errors.New("instance lock already released")
	}
	if err := rejectSymlinkOrNonRegular(l.path); err != nil {
		return err
	}
	existing, err := readInstanceLockRecord(l.path)
	if err != nil {
		return fmt.Errorf("verify instance lock ownership: %w", err)
	}
	if !sameLockOwner(existing, l.record) {
		return errors.New("instance lock ownership lost")
	}
	updated := l.record
	updated.HeartbeatUnix = time.Now().UTC().Unix()
	payload, err := json.Marshal(updated)
	if err != nil {
		return fmt.Errorf("marshal heartbeat record: %w", err)
	}
	payload = append(payload, '\n')
	if err := atomicReplaceLockFile(l.path, payload); err != nil {
		return err
	}
	l.record = updated
	return nil
}

func (l *InstanceLock) Release() error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.released {
		return nil
	}
	l.released = true
	if err := rejectSymlinkOrNonRegular(l.path); err != nil {
		return err
	}
	existing, err := readInstanceLockRecord(l.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if !sameLockOwner(existing, l.record) {
		return nil
	}
	if err := os.Remove(l.path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove instance lock: %w", err)
	}
	return nil
}

func newLocalLockRecord(socketPath string) (InstanceLockRecord, error) {
	host, err := os.Hostname()
	if err != nil || strings.TrimSpace(host) == "" {
		host = "localhost"
	}
	now := time.Now().UTC()
	startNano, ok := processStartTimeUnixNano(os.Getpid())
	if !ok || startNano <= 0 {
		startNano = currentProcessIncarnationNano
	}
	return InstanceLockRecord{
		PID:               os.Getpid(),
		StartTimeUnixNano: startNano,
		HostName:          strings.TrimSpace(host),
		AcquiredAtUnix:    now.Unix(),
		HeartbeatUnix:     now.Unix(),
		SocketPath:        strings.TrimSpace(socketPath),
	}, nil
}

func ensurePrivateLockDir(solirHome string) (string, error) {
	cleanHome := strings.TrimSpace(solirHome)
	if cleanHome == "" || strings.ContainsAny(cleanHome, "\x00\r\n") {
		return "", fmt.Errorf("%w: invalid solir home", ErrUnsafeLockPath)
	}
	if err := ensureNonSymlinkDir(cleanHome); err != nil {
		return "", err
	}
	runDir := filepath.Join(cleanHome, "run")
	if err := ensureNonSymlinkDir(runDir); err != nil {
		return "", err
	}
	if err := os.Chmod(runDir, 0o700); err != nil {
		return "", fmt.Errorf("chmod lock directory: %w", err)
	}
	return runDir, nil
}

func ensureNonSymlinkDir(dir string) error {
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		if mkErr := os.MkdirAll(dir, 0o700); mkErr != nil {
			return fmt.Errorf("create lock directory: %w", mkErr)
		}
		info, err = os.Lstat(dir)
	}
	if err != nil {
		return fmt.Errorf("stat lock directory: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%w: symlink directory %s", ErrUnsafeLockPath, dir)
	}
	if !info.IsDir() {
		return fmt.Errorf("%w: non-directory path %s", ErrUnsafeLockPath, dir)
	}
	return nil
}

func rejectSymlinkOrNonRegular(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("lstat lock path: %w", err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%w: symlink lock file %s", ErrUnsafeLockPath, path)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%w: non-regular lock file %s", ErrUnsafeLockPath, path)
	}
	return nil
}

func tryCreateInstanceLockFile(lockPath string, payload []byte) (bool, error) {
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY|openLockNoFollowFlag, 0o600)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return false, nil
		}
		if symErr := rejectSymlinkOrNonRegular(lockPath); symErr != nil {
			return false, symErr
		}
		return false, fmt.Errorf("create instance lock: %w", err)
	}
	if err := writeSyncAndCloseLockFile(f, payload); err != nil {
		if remErr := os.Remove(lockPath); remErr != nil && !errors.Is(remErr, os.ErrNotExist) {
			slog.Debug("cleanup failed instance lock", "path", lockPath, "err", remErr)
		}
		return false, err
	}
	return true, nil
}

func writeSyncAndCloseLockFile(f *os.File, payload []byte) error {
	if _, err := f.Write(payload); err != nil {
		if closeErr := f.Close(); closeErr != nil {
			slog.Debug("close lock file after write error", "err", closeErr)
		}
		return fmt.Errorf("write instance lock: %w", err)
	}
	if err := f.Sync(); err != nil {
		if closeErr := f.Close(); closeErr != nil {
			slog.Debug("close lock file after sync error", "err", closeErr)
		}
		return fmt.Errorf("sync instance lock: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close instance lock: %w", err)
	}
	return nil
}

func inspectOrReclaimExistingLock(runDir, lockPath, currentHost string) error {
	if err := rejectSymlinkOrNonRegular(lockPath); err != nil {
		return err
	}
	now := time.Now().UTC()
	existing, err := readInstanceLockRecord(lockPath)
	if err == nil && isLockHolderLive(existing, currentHost, now) {
		return fmt.Errorf("%w: pid=%d host=%s", ErrDaemonAlreadyRunning, existing.PID, existing.HostName)
	}
	if err != nil && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return reclaimStaleInstanceLock(runDir, lockPath, currentHost)
}

func reclaimStaleInstanceLock(runDir, lockPath, currentHost string) error {
	reclaimPath := filepath.Join(runDir, instanceReclaimFileName)
	acquired, err := acquireReclaimGuard(reclaimPath)
	if err != nil || !acquired {
		return err
	}
	defer func() {
		if remErr := os.Remove(reclaimPath); remErr != nil && !errors.Is(remErr, os.ErrNotExist) {
			slog.Debug("remove reclaim guard", "path", reclaimPath, "err", remErr)
		}
	}()
	if err := rejectSymlinkOrNonRegular(lockPath); err != nil {
		return err
	}
	now := time.Now().UTC()
	existing, err := readInstanceLockRecord(lockPath)
	if err == nil && isLockHolderLive(existing, currentHost, now) {
		return fmt.Errorf("%w: pid=%d host=%s", ErrDaemonAlreadyRunning, existing.PID, existing.HostName)
	}
	if err != nil && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if remErr := os.Remove(lockPath); remErr != nil && !errors.Is(remErr, os.ErrNotExist) {
		return fmt.Errorf("remove stale instance lock: %w", remErr)
	}
	return nil
}

func acquireReclaimGuard(reclaimPath string) (bool, error) {
	if err := rejectSymlinkOrNonRegular(reclaimPath); err != nil {
		return false, err
	}
	f, err := os.OpenFile(reclaimPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY|openLockNoFollowFlag, 0o600)
	if err == nil {
		return true, f.Close()
	}
	if !errors.Is(err, os.ErrExist) {
		return false, fmt.Errorf("create reclaim guard: %w", err)
	}
	info, statErr := os.Lstat(reclaimPath)
	if statErr != nil || time.Since(info.ModTime()) < instanceReclaimStaleAfter {
		return false, nil
	}
	if remErr := os.Remove(reclaimPath); remErr != nil && !errors.Is(remErr, os.ErrNotExist) {
		return false, fmt.Errorf("remove stale reclaim guard: %w", remErr)
	}
	f2, retryErr := os.OpenFile(reclaimPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY|openLockNoFollowFlag, 0o600)
	if retryErr != nil {
		if errors.Is(retryErr, os.ErrExist) {
			return false, nil
		}
		return false, fmt.Errorf("recreate reclaim guard: %w", retryErr)
	}
	return true, f2.Close()
}

func readInstanceLockRecord(lockPath string) (InstanceLockRecord, error) {
	if err := rejectSymlinkOrNonRegular(lockPath); err != nil {
		return InstanceLockRecord{}, err
	}
	f, err := os.OpenFile(lockPath, os.O_RDONLY|openLockNoFollowFlag, 0)
	if err != nil {
		return InstanceLockRecord{}, err
	}
	defer func() { _ = f.Close() }()
	raw, err := io.ReadAll(io.LimitReader(f, maxInstanceLockRecordBytes))
	if err != nil {
		return InstanceLockRecord{}, err
	}
	var rec InstanceLockRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return InstanceLockRecord{}, err
	}
	return rec, nil
}

func atomicReplaceLockFile(lockPath string, payload []byte) error {
	dir := filepath.Dir(lockPath)
	tmp, err := os.CreateTemp(dir, ".solird.lock.hb-*")
	if err != nil {
		return fmt.Errorf("create heartbeat temp file: %w", err)
	}
	tmpPath := tmp.Name()
	if err := tmp.Chmod(0o600); err != nil {
		cleanupTempLockFile(tmp, tmpPath)
		return fmt.Errorf("chmod heartbeat temp file: %w", err)
	}
	if err := writeSyncAndCloseLockFile(tmp, payload); err != nil {
		if remErr := os.Remove(tmpPath); remErr != nil && !errors.Is(remErr, os.ErrNotExist) {
			slog.Debug("remove failed heartbeat temp file", "path", tmpPath, "err", remErr)
		}
		return err
	}
	if err := rejectSymlinkOrNonRegular(lockPath); err != nil {
		if remErr := os.Remove(tmpPath); remErr != nil && !errors.Is(remErr, os.ErrNotExist) {
			slog.Debug("remove temp file after symlink check", "path", tmpPath, "err", remErr)
		}
		return err
	}
	if err := os.Rename(tmpPath, lockPath); err != nil {
		if remErr := os.Remove(tmpPath); remErr != nil && !errors.Is(remErr, os.ErrNotExist) {
			slog.Debug("remove temp file after rename error", "path", tmpPath, "err", remErr)
		}
		return fmt.Errorf("replace instance lock file: %w", err)
	}
	return nil
}

func cleanupTempLockFile(f *os.File, path string) {
	if err := f.Close(); err != nil {
		slog.Debug("close temp lock file", "path", path, "err", err)
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		slog.Debug("remove temp lock file", "path", path, "err", err)
	}
}

func isLockHolderLive(existing InstanceLockRecord, currentHost string, now time.Time) bool {
	if existing.PID <= 0 {
		return false
	}
	if strings.TrimSpace(existing.HostName) != strings.TrimSpace(currentHost) {
		return false
	}
	if !processAliveAndMatches(existing.PID, existing.StartTimeUnixNano) {
		return false
	}
	if existing.StartTimeUnixNano <= 0 && existing.HeartbeatUnix > 0 {
		return now.Unix()-existing.HeartbeatUnix <= int64(instanceLockHeartbeatTTL/time.Second)
	}
	return true
}

func sameLockOwner(a, b InstanceLockRecord) bool {
	return a.PID == b.PID &&
		a.StartTimeUnixNano == b.StartTimeUnixNano &&
		a.HostName == b.HostName
}
