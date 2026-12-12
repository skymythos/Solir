package daemon

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestAcquireInstanceLockSecondAcquireFailsAndReleaseAllowsReacquire(t *testing.T) {
	solirHome := t.TempDir()
	sockPath := filepath.Join(solirHome, "run", "solird.sock")

	lock, err := AcquireInstanceLock(solirHome, sockPath)
	if err != nil {
		t.Fatalf("AcquireInstanceLock: %v", err)
	}
	defer func() { _ = lock.Release() }()

	assertUnixLockPermissions(t, solirHome, lock.Path())

	rec := lock.Record()
	if rec.PID != os.Getpid() || rec.StartTimeUnixNano <= 0 || rec.HostName == "" || rec.SocketPath != sockPath {
		t.Fatalf("unexpected lock record: %+v", rec)
	}

	_, err = AcquireInstanceLock(solirHome, sockPath)
	if !errors.Is(err, ErrDaemonAlreadyRunning) {
		t.Fatalf("expected ErrDaemonAlreadyRunning on second acquire, got %v", err)
	}
	if !strings.Contains(err.Error(), strconv.Itoa(os.Getpid())) {
		t.Fatalf("expected holder PID in error message, got %q", err.Error())
	}

	if err := lock.RefreshHeartbeat(); err != nil {
		t.Fatalf("RefreshHeartbeat: %v", err)
	}
	reloaded, err := readInstanceLockRecord(lock.Path())
	if err != nil {
		t.Fatalf("readInstanceLockRecord: %v", err)
	}
	if reloaded.PID != os.Getpid() || reloaded.HeartbeatUnix < rec.HeartbeatUnix {
		t.Fatalf("unexpected refreshed record: %+v", reloaded)
	}

	if err := lock.Release(); err != nil {
		t.Fatalf("Release: %v", err)
	}
	if _, statErr := os.Lstat(lock.Path()); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("expected lock file removed after Release, statErr=%v", statErr)
	}

	reacquired, err := AcquireInstanceLock(solirHome, sockPath)
	if err != nil {
		t.Fatalf("re-acquire after release failed: %v", err)
	}
	defer func() { _ = reacquired.Release() }()
}

func TestAcquireInstanceLockReclaimsStaleDeadPIDAndClonedLocks(t *testing.T) {
	host, err := os.Hostname()
	if err != nil || strings.TrimSpace(host) == "" {
		host = "localhost"
	}
	staleCases := []struct {
		name   string
		record InstanceLockRecord
	}{
		{
			name: "dead-pid",
			record: InstanceLockRecord{
				PID:               99999999,
				StartTimeUnixNano: 123456789,
				HostName:          host,
				AcquiredAtUnix:    time.Now().UTC().Add(-2 * time.Minute).Unix(),
				HeartbeatUnix:     time.Now().UTC().Add(-2 * time.Minute).Unix(),
				SocketPath:        "/tmp/old.sock",
			},
		},
		{
			name: "pid-reuse-different-start-time",
			record: InstanceLockRecord{
				PID:               os.Getpid(),
				StartTimeUnixNano: 1,
				HostName:          host,
				AcquiredAtUnix:    time.Now().UTC().Add(-time.Minute).Unix(),
				HeartbeatUnix:     time.Now().UTC().Add(-time.Minute).Unix(),
				SocketPath:        "/tmp/reused.sock",
			},
		},
		{
			name: "cloned-different-hostname",
			record: InstanceLockRecord{
				PID:               os.Getpid(),
				StartTimeUnixNano: currentProcessIncarnationNano,
				HostName:          host + "-cloned-vm",
				AcquiredAtUnix:    time.Now().UTC().Unix(),
				HeartbeatUnix:     time.Now().UTC().Unix(),
				SocketPath:        "/tmp/cloned.sock",
			},
		},
	}

	for _, tc := range staleCases {
		t.Run(tc.name, func(t *testing.T) {
			solirHome := t.TempDir()
			runDir := filepath.Join(solirHome, "run")
			if mkErr := os.MkdirAll(runDir, 0o700); mkErr != nil {
				t.Fatal(mkErr)
			}
			raw, marshalErr := json.Marshal(tc.record)
			if marshalErr != nil {
				t.Fatal(marshalErr)
			}
			lockPath := filepath.Join(runDir, instanceLockFileName)
			if writeErr := os.WriteFile(lockPath, raw, 0o600); writeErr != nil {
				t.Fatal(writeErr)
			}

			sockPath := filepath.Join(runDir, "fresh.sock")
			lock, acqErr := AcquireInstanceLock(solirHome, sockPath)
			if acqErr != nil {
				t.Fatalf("expected stale lock (%s) to be reclaimed, got %v", tc.name, acqErr)
			}
			defer func() { _ = lock.Release() }()
			if lock.Record().PID != os.Getpid() || lock.Record().SocketPath != sockPath {
				t.Fatalf("unexpected reclaimed lock record: %+v", lock.Record())
			}
		})
	}
}

func TestAcquireInstanceLockRejectsSymlinkedLockAndRunDir(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix symlink test")
	}

	t.Run("symlink-lock-file", func(t *testing.T) {
		solirHome := t.TempDir()
		runDir := filepath.Join(solirHome, "run")
		if err := os.MkdirAll(runDir, 0o700); err != nil {
			t.Fatal(err)
		}
		target := filepath.Join(t.TempDir(), "victim.txt")
		if err := os.WriteFile(target, []byte("keep"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, filepath.Join(runDir, instanceLockFileName)); err != nil {
			t.Fatal(err)
		}
		if _, err := AcquireInstanceLock(solirHome, "/tmp/solird.sock"); !errors.Is(err, ErrUnsafeLockPath) {
			t.Fatalf("expected ErrUnsafeLockPath for symlinked lock file, got %v", err)
		}
	})

	t.Run("dangling-symlink-lock-file", func(t *testing.T) {
		solirHome := t.TempDir()
		runDir := filepath.Join(solirHome, "run")
		if err := os.MkdirAll(runDir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(t.TempDir(), "does-not-exist"), filepath.Join(runDir, instanceLockFileName)); err != nil {
			t.Fatal(err)
		}
		if _, err := AcquireInstanceLock(solirHome, "/tmp/solird.sock"); !errors.Is(err, ErrUnsafeLockPath) {
			t.Fatalf("expected ErrUnsafeLockPath for dangling symlink lock file, got %v", err)
		}
	})

	t.Run("symlink-run-dir", func(t *testing.T) {
		solirHome := t.TempDir()
		externalDir := t.TempDir()
		if err := os.Symlink(externalDir, filepath.Join(solirHome, "run")); err != nil {
			t.Fatal(err)
		}
		if _, err := AcquireInstanceLock(solirHome, "/tmp/solird.sock"); !errors.Is(err, ErrUnsafeLockPath) {
			t.Fatalf("expected ErrUnsafeLockPath for symlinked run dir, got %v", err)
		}
	})
}

func TestInstanceLockReleaseDoesNotRemoveDifferentOwner(t *testing.T) {
	solirHome := t.TempDir()
	lock, err := AcquireInstanceLock(solirHome, "/tmp/one.sock")
	if err != nil {
		t.Fatal(err)
	}

	other := InstanceLockRecord{
		PID:               os.Getpid(),
		StartTimeUnixNano: lock.Record().StartTimeUnixNano + 999,
		HostName:          lock.Record().HostName,
		AcquiredAtUnix:    time.Now().UTC().Unix(),
		HeartbeatUnix:     time.Now().UTC().Unix(),
		SocketPath:        "/tmp/two.sock",
	}
	raw, err := json.Marshal(other)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lock.Path(), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	if err := lock.Release(); err != nil {
		t.Fatalf("Release: %v", err)
	}
	stillThere, err := readInstanceLockRecord(lock.Path())
	if err != nil {
		t.Fatalf("expected other owner's lock file to remain intact, got %v", err)
	}
	if stillThere.SocketPath != "/tmp/two.sock" {
		t.Fatalf("unexpected lock contents: %+v", stillThere)
	}
}

func assertUnixLockPermissions(t *testing.T, solirHome, lockPath string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		return
	}
	runInfo, statErr := os.Lstat(filepath.Join(solirHome, "run"))
	if statErr != nil {
		t.Fatal(statErr)
	}
	if runInfo.Mode().Perm() != 0o700 {
		t.Fatalf("expected run dir mode 0700, got %o", runInfo.Mode().Perm())
	}
	fileInfo, fileErr := os.Lstat(lockPath)
	if fileErr != nil {
		t.Fatal(fileErr)
	}
	if fileInfo.Mode().Perm() != 0o600 {
		t.Fatalf("expected lock file mode 0600, got %o", fileInfo.Mode().Perm())
	}
}
