package sandbox

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func findTerminalHostTestBinary() string {
	candidates := []string{
		filepath.Join("..", "..", "bin", "solir-terminal-host"),
		filepath.Join("..", "..", "target", "release", "solir-terminal-host"),
		filepath.Join("..", "..", "target", "debug", "solir-terminal-host"),
	}
	for _, p := range candidates {
		abs, err := filepath.Abs(p)
		if err == nil && isExecutableFile(abs) {
			return abs
		}
	}
	return ""
}

func TestTerminalHostClientGracefulNoOpWhenBinaryAbsent(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix domain socket test")
	}
	sockDir, err := os.MkdirTemp("/tmp", "solir-th-absent-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = os.RemoveAll(sockDir)
	})
	sockPath := filepath.Join(sockDir, "th.sock")

	client := NewTerminalHostClientWithBinary(sockPath, "/nonexistent/solir-terminal-host")
	if err := client.EnsureRunning(context.Background()); !errors.Is(err, ErrTerminalHostUnavailable) {
		t.Fatalf("expected ErrTerminalHostUnavailable, got %v", err)
	}

	solirHome := t.TempDir()
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "ws")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	policy, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	collector := newOutputCollector()
	mgr := NewPTYManager(PTYManagerConfig{
		Policy:             policy,
		UserHome:           userHome,
		OnOutput:           collector.record,
		TerminalHostSocket: sockPath,
		TerminalHostBin:    "/nonexistent/solir-terminal-host",
	})
	t.Cleanup(func() {
		_ = mgr.Close()
	})

	if _, err := mgr.Spawn(context.Background(), PtySpawnInput{
		SessionID: "noop-1",
		ProjectID: "proj-1",
		Cwd:       workspace,
		Profile:   PtyProfileSandboxed,
		Shell:     "/bin/sh",
	}); err != nil {
		t.Fatalf("Spawn with absent terminal host: %v", err)
	}
	if err := mgr.Write("noop-1", []byte("printf 'NOOP_OK\\n'\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	collector.waitContains(t, "noop-1", "NOOP_OK", 5*time.Second)

	scrollback, err := mgr.ScrollbackForSession(context.Background(), "noop-1")
	if err != nil || len(scrollback) != 0 {
		t.Fatalf("expected empty graceful scrollback, got len=%d err=%v", len(scrollback), err)
	}
}

func TestTerminalHostScrollbackSurvivesPTYManagerRestart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix domain socket test")
	}
	binPath := findTerminalHostTestBinary()
	if binPath == "" {
		t.Skip("solir-terminal-host binary not built; run make build-rust-sidecars")
	}

	sockDir, err := os.MkdirTemp("/tmp", "solir-th-live-*")
	if err != nil {
		t.Fatal(err)
	}
	sockPath := filepath.Join(sockDir, "th.sock")
	t.Cleanup(func() {
		_ = NewTerminalHostClientWithBinary(sockPath, binPath).Shutdown(context.Background())
		_ = os.RemoveAll(sockDir)
	})

	solirHome := t.TempDir()
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "ws")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	policy, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}

	collector := newOutputCollector()
	mgr1 := NewPTYManager(PTYManagerConfig{
		Policy:             policy,
		UserHome:           userHome,
		OnOutput:           collector.record,
		TerminalHostSocket: sockPath,
		TerminalHostBin:    binPath,
	})
	if _, err := mgr1.Spawn(context.Background(), PtySpawnInput{
		SessionID: "persist-1",
		ProjectID: "proj-1",
		Cwd:       workspace,
		Profile:   PtyProfileSandboxed,
		Shell:     "/bin/sh",
	}); err != nil {
		_ = mgr1.Close()
		t.Fatalf("Spawn: %v", err)
	}
	if err := mgr1.Write("persist-1", []byte("printf 'SURVIVES_SOLIRD_RESTART_OK\\n'\n")); err != nil {
		_ = mgr1.Close()
		t.Fatalf("Write: %v", err)
	}
	collector.waitContains(t, "persist-1", "SURVIVES_SOLIRD_RESTART_OK", 5*time.Second)

	if err := mgr1.Close(); err != nil {
		t.Fatalf("mgr1.Close: %v", err)
	}

	mgr2 := NewPTYManager(PTYManagerConfig{
		Policy:             policy,
		UserHome:           userHome,
		TerminalHostSocket: sockPath,
		TerminalHostBin:    binPath,
	})
	t.Cleanup(func() {
		_ = mgr2.Close()
	})

	replayed, err := mgr2.ScrollbackForSession(context.Background(), "persist-1")
	if err != nil {
		t.Fatalf("ScrollbackForSession after restart: %v", err)
	}
	if !strings.Contains(string(replayed), "SURVIVES_SOLIRD_RESTART_OK") {
		t.Fatalf("expected preserved scrollback after restart, got %q", string(replayed))
	}
}
