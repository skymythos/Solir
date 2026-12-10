package sandbox

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

type outputCollector struct {
	mu     sync.Mutex
	buf    map[string]*bytes.Buffer
	notify chan struct{}
}

func newOutputCollector() *outputCollector {
	return &outputCollector{
		buf:    make(map[string]*bytes.Buffer),
		notify: make(chan struct{}, 64),
	}
}

func (c *outputCollector) record(sessionID string, _ PtyProfile, chunk []byte) {
	c.mu.Lock()
	b := c.buf[sessionID]
	if b == nil {
		b = &bytes.Buffer{}
		c.buf[sessionID] = b
	}
	b.Write(chunk)
	c.mu.Unlock()
	select {
	case c.notify <- struct{}{}:
	default:
	}
}

func (c *outputCollector) text(sessionID string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	b := c.buf[sessionID]
	if b == nil {
		return ""
	}
	return b.String()
}

func (c *outputCollector) waitContains(t *testing.T, sessionID, substr string, timeout time.Duration) string {
	t.Helper()
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	for {
		cur := c.text(sessionID)
		if strings.Contains(cur, substr) {
			return cur
		}
		select {
		case <-c.notify:
		case <-deadline.C:
			t.Fatalf("timed out waiting for %q in pty %s output; got:\n%s", substr, sessionID, cur)
		}
	}
}

func TestPTYManagerSandboxedLifecycleAndSeatbeltIsolation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix pty test")
	}
	solirHome := t.TempDir()
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "workspace")
	sshDir := filepath.Join(userHome, ".ssh")
	for _, dir := range []string{workspace, sshDir} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	sshKey := filepath.Join(sshDir, "id_ed25519")
	if err := os.WriteFile(sshKey, []byte("TOP-SECRET-SSH-KEY"), 0o600); err != nil {
		t.Fatal(err)
	}

	policy, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	if !policy.Snapshot().SandboxAutoAllow {
		t.Fatal("expected SandboxAutoAllow to default to true")
	}

	const secret = "sk-sandbox-pty-secret-77777"
	collector := newOutputCollector()
	mgr := NewPTYManager(PTYManagerConfig{
		Policy:   policy,
		UserHome: userHome,
		ScrubBytes: func(in []byte) []byte {
			return bytes.ReplaceAll(in, []byte(secret), []byte("[REDACTED]"))
		},
		SecretValues: func() []string {
			return []string{secret}
		},
		OnOutput: collector.record,
	})
	defer func() {
		if closeErr := mgr.Close(); closeErr != nil {
			t.Fatalf("Close: %v", closeErr)
		}
	}()

	info, err := mgr.Spawn(context.Background(), PtySpawnInput{
		SessionID: "sb-1",
		ProjectID: "proj-1",
		Cwd:       workspace,
		Profile:   PtyProfileSandboxed,
		Cols:      80,
		Rows:      24,
		Shell:     "/bin/sh",
	})
	if err != nil {
		t.Fatalf("Spawn sandboxed pty: %v", err)
	}
	if info.Profile != PtyProfileSandboxed || !info.Running || !info.SandboxAutoAllow || info.Cols != 80 || info.Rows != 24 {
		t.Fatalf("unexpected sandboxed pty info: %+v", info)
	}

	if err := mgr.Write("sb-1", []byte("printf 'ECHO_OK "+secret+"\\n'\n")); err != nil {
		t.Fatalf("Write echo: %v", err)
	}
	out := collector.waitContains(t, "sb-1", "ECHO_OK [REDACTED]", 5*time.Second)
	if strings.Contains(out, secret) {
		t.Fatalf("secret leaked in pty output: %q", out)
	}

	resized, err := mgr.Resize("sb-1", 120, 40)
	if err != nil {
		t.Fatalf("Resize: %v", err)
	}
	if resized.Cols != 120 || resized.Rows != 40 {
		t.Fatalf("unexpected resized dimensions: %+v", resized)
	}
	if err := mgr.Write("sb-1", []byte("stty size\n")); err != nil {
		t.Fatalf("Write stty: %v", err)
	}
	collector.waitContains(t, "sb-1", "40 120", 5*time.Second)

	assertDarwinSeatbeltBlocksSSH(t, mgr, collector, "sb-1", sshKey)

	killed, err := mgr.Kill("sb-1")
	if err != nil || !killed {
		t.Fatalf("Kill failed: killed=%v err=%v", killed, err)
	}
	if got := mgr.ListAllLocal(""); len(got) != 0 {
		t.Fatalf("expected 0 sessions after kill, got %d", len(got))
	}
}

func assertDarwinSeatbeltBlocksSSH(t *testing.T, mgr *PTYManager, collector *outputCollector, sessionID, sshKey string) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		return
	}
	if _, statErr := os.Stat("/usr/bin/sandbox-exec"); statErr != nil {
		return
	}
	cmd := "cat '" + sshKey + "' >/dev/null 2>&1 && printf 'SSH_%s\\n' READ_BAD || printf 'SSH_%s\\n' BLOCKED_OK\n"
	if err := mgr.Write(sessionID, []byte(cmd)); err != nil {
		t.Fatalf("Write ssh check: %v", err)
	}
	sbOut := collector.waitContains(t, sessionID, "SSH_BLOCKED_OK", 5*time.Second)
	if strings.Contains(sbOut, "TOP-SECRET-SSH-KEY") || strings.Contains(sbOut, "SSH_READ_BAD") {
		t.Fatalf("seatbelt failed to block ~/.ssh inside sandboxed pty:\n%s", sbOut)
	}
}

func TestPTYManagerHostShellPhysicalSeparation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix pty test")
	}
	solirHome := t.TempDir()
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	policy, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	mgr := NewPTYManager(PTYManagerConfig{
		Policy:   policy,
		UserHome: userHome,
	})
	defer func() {
		if closeErr := mgr.Close(); closeErr != nil {
			t.Fatalf("Close: %v", closeErr)
		}
	}()

	sbInfo, err := mgr.Spawn(context.Background(), PtySpawnInput{
		SessionID: "sb-lane",
		ProjectID: "proj-a",
		Cwd:       workspace,
		Profile:   PtyProfileSandboxed,
		Shell:     "/bin/sh",
	})
	if err != nil {
		t.Fatalf("Spawn sandboxed: %v", err)
	}
	hostInfo, err := mgr.Spawn(context.Background(), PtySpawnInput{
		SessionID: "host-lane",
		ProjectID: "proj-a",
		Cwd:       workspace,
		Profile:   PtyProfileHostShell,
		Shell:     "/bin/sh",
	})
	if err != nil {
		t.Fatalf("Spawn host_shell: %v", err)
	}
	if !sbInfo.SandboxAutoAllow || hostInfo.SandboxAutoAllow {
		t.Fatalf("unexpected auto-allow flags: sb=%v host=%v", sbInfo.SandboxAutoAllow, hostInfo.SandboxAutoAllow)
	}

	if got := mgr.ListAllLocal(""); len(got) != 2 {
		t.Fatalf("expected 2 local sessions, got %d", len(got))
	}
	agentView := mgr.AgentView()
	if got := agentView.List(""); len(got) != 1 || got[0].SessionID != "sb-lane" {
		t.Fatalf("agent view must never expose host_shell sessions, got %+v", got)
	}
	if got := mgr.ListForAgent(""); len(got) != 1 || got[0].SessionID != "sb-lane" {
		t.Fatalf("ListForAgent must never expose host_shell sessions, got %+v", got)
	}
	if got := mgr.ListForPairedPeer(""); len(got) != 1 || got[0].SessionID != "sb-lane" {
		t.Fatalf("ListForPairedPeer must never expose host_shell sessions, got %+v", got)
	}
	if err := agentView.Write("host-lane", []byte("id\n")); !errors.Is(err, ErrPTYNotFound) {
		t.Fatalf("expected ErrPTYNotFound when agent attempts to write host_shell, got %v", err)
	}
}

func TestPTYManagerRejectsProtectedCwdForSandboxed(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	sshDir := filepath.Join(userHome, ".ssh")
	if err := os.MkdirAll(sshDir, 0o700); err != nil {
		t.Fatal(err)
	}
	policy, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	mgr := NewPTYManager(PTYManagerConfig{
		Policy:   policy,
		UserHome: userHome,
	})
	defer func() { _ = mgr.Close() }()

	if _, err := mgr.Spawn(context.Background(), PtySpawnInput{
		SessionID: "bad-cwd",
		Cwd:       sshDir,
		Profile:   PtyProfileSandboxed,
		Shell:     "/bin/sh",
	}); err == nil {
		t.Fatal("expected sandboxed pty spawn in ~/.ssh to be rejected")
	}
}

func TestPolicyStoreSandboxAutoAllowAndLoopbackGrant(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	store, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	if !store.Snapshot().SandboxAutoAllow {
		t.Fatal("expected SandboxAutoAllow true by default")
	}
	updated, err := store.SetSandboxAutoAllow(false)
	if err != nil || updated.SandboxAutoAllow {
		t.Fatalf("SetSandboxAutoAllow(false) failed: snap=%+v err=%v", updated, err)
	}
	reloaded, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.Snapshot().SandboxAutoAllow {
		t.Fatal("expected SandboxAutoAllow=false to persist across reopen")
	}
	if reloaded.HasExplicitLoopbackGrant("localhost", "") || reloaded.HasExplicitLoopbackGrant("127.0.0.1", "") || reloaded.HasExplicitLoopbackGrant("::1", "") {
		t.Fatal("expected loopback hosts to have no explicit grant by default")
	}
	if _, err := reloaded.AllowDomain(DomainRule{Host: "localhost", Scope: ScopeProject}); err != nil {
		t.Fatal(err)
	}
	if !reloaded.HasExplicitLoopbackGrant("localhost:3000", "") {
		t.Fatal("expected explicit localhost grant to match localhost:3000")
	}
	if reloaded.HasExplicitLoopbackGrant("169.254.169.254", "") || reloaded.HasExplicitLoopbackGrant("example.com", "") {
		t.Fatal("expected non-loopback hosts to return false from HasExplicitLoopbackGrant")
	}
}
