package projects

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func initTestGitRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	run := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
		}
	}
	run("init")
	run("config", "user.email", "skybot@example.com")
	run("config", "user.name", "SkyBot Test")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("# demo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "README.md")
	run("commit", "-m", "init")
	return dir
}

func TestWorktreeAndCollectDiff(t *testing.T) {
	repo := initTestGitRepo(t)
	wtBase := filepath.Join(t.TempDir(), "worktrees")
	wtDir, mode, branch, err := PrepareWorktree(context.Background(), repo, wtBase, "th-12345678", "fix coupon cas")
	if err != nil {
		t.Fatalf("PrepareWorktree failed: %v", err)
	}
	if mode != "worktree" || !strings.HasPrefix(branch, "skybot/fix-coupon-cas-") {
		t.Fatalf("unexpected worktree result: mode=%q branch=%q", mode, branch)
	}

	if err := os.WriteFile(filepath.Join(wtDir, "README.md"), []byte("# demo\nupdated line\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wtDir, "new.go"), []byte("package demo\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	summary, files := CollectDiff(context.Background(), wtDir)
	if len(files) != 2 || !strings.Contains(summary, "2 file(s) changed") {
		t.Fatalf("unexpected diff: summary=%q files=%+v", summary, files)
	}
}

func TestManagerModelUnconfiguredError(t *testing.T) {
	for _, key := range []string{
		"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY",
		"OPENROUTER_API_KEY", "DEEPSEEK_API_KEY", "DASHSCOPE_API_KEY", "XAI_API_KEY",
		"GROQ_API_KEY", "MISTRAL_API_KEY", "PI_CODING_AGENT_DIR",
	} {
		t.Setenv(key, "")
	}

	tmp := t.TempDir()
	mockPi := filepath.Join(tmp, "mock-pi.sh")
	_ = os.WriteFile(mockPi, []byte("#!/bin/sh\necho 1.6.1\n"), 0o755)
	t.Setenv("SKYBOT_PI_CLI", mockPi)

	repo := initTestGitRepo(t)
	mgr := NewManager(filepath.Join(tmp, "skybot-home"), filepath.Join(tmp, "user-home"), func() map[string]string {
		return nil
	})
	defer func() { _ = mgr.Close() }()

	_, err := mgr.SendMainInput(context.Background(), MainInputRequest{
		ProjectID:      "p1",
		ProjectDir:     repo,
		Message:        "hello",
		CoordinatorCLI: "pi",
	})
	if !errors.Is(err, ErrPiModelUnconfigured) {
		t.Fatalf("expected ErrPiModelUnconfigured, got %v", err)
	}
}

func TestManagerEndToEndPiOrchestrationAndSteer(t *testing.T) {
	tmp := t.TempDir()
	nodePath := findHostNodeForTest(t)

	// Deterministic mock local CLI (`claude`) that creates a file in workDir.
	mockCLI := filepath.Join(tmp, "mock-claude.sh")
	cliScript := `#!/bin/sh
echo "mock claude running in $(pwd)"
echo "fixed cas race" >> fix_result.txt
`
	if err := os.WriteFile(mockCLI, []byte(cliScript), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SKYBOT_CLI_OVERRIDE_CLAUDE", mockCLI)

	// Deterministic mock Pi RPC script using the Go loopback bridge.
	mockPi := filepath.Join(tmp, "mock-pi.mjs")
	piScript := `
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { request } from "node:http";

const bridgeUrl = process.env.SKYBOT_PI_BRIDGE_URL;
const bridgeToken = process.env.SKYBOT_PI_BRIDGE_TOKEN;
const emit = (obj) => stdout.write(JSON.stringify(obj) + "\n");

function callBridge(name, input) {
  return new Promise((resolve, reject) => {
    const u = new URL(bridgeUrl + "/tool");
    const body = JSON.stringify({ id: "call-1", name, input });
    const req = request({
      hostname: u.hostname, port: u.port, path: u.pathname, method: "POST",
      headers: { authorization: "Bearer " + bridgeToken, "content-type": "application/json", "content-length": Buffer.byteLength(body) }
    }, (res) => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

emit({ type: "extension_ui_request", id: "r1", method: "notify", message: "skybot_pi_bridge_ready" });

let timer = null;
const rl = createInterface({ input: stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  if (cmd.type === "get_state") {
    emit({ id: cmd.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-main-1", isStreaming: !!timer, model: { provider: "anthropic", id: "claude-sonnet-4-5" } } });
  } else if (cmd.type === "get_available_models") {
    emit({ id: cmd.id, type: "response", command: "get_available_models", success: true, data: { models: [{ provider: "anthropic", id: "claude-sonnet-4-5" }] } });
  } else if (cmd.type === "prompt") {
    emit({ id: cmd.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    emit({ type: "agent_start" });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "已派发执行线程，" } });
    emit({ type: "tool_execution_start", toolCallId: "tc-dispatch", toolName: "project_dispatch_thread", args: { cli: "claude", title: "fix-cas" } });
    const res = await callBridge("project_dispatch_thread", { title: "fix-cas", prompt: "fix cas race", cli: "claude", wait: true });
    emit({ type: "tool_execution_end", toolCallId: "tc-dispatch", toolName: "project_dispatch_thread", result: res, isError: false });
    await callBridge("project_memory_write", { entry: "使用 worktree 隔离修复 CAS" });
    timer = setTimeout(() => {
      timer = null;
      emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "汇总完成。" } });
      emit({ type: "agent_end" });
      emit({ type: "agent_settled" });
    }, 150);
  } else if (cmd.type === "steer") {
    emit({ id: cmd.id, type: "response", command: "steer", success: true });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "[收到补充:" + cmd.message + "]" } });
  } else if (cmd.type === "abort") {
    if (timer) { clearTimeout(timer); timer = null; }
    emit({ id: cmd.id, type: "response", command: "abort", success: true });
    emit({ type: "agent_end" });
    emit({ type: "agent_settled" });
  }
});
`
	if err := os.WriteFile(mockPi, []byte(piScript), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SKYBOT_NODE_BIN", nodePath)
	t.Setenv("SKYBOT_PI_CLI", mockPi)

	repo := initTestGitRepo(t)
	mgr := NewManager(filepath.Join(tmp, "skybot-home"), filepath.Join(tmp, "user-home"), func() map[string]string {
		return map[string]string{"ANTHROPIC_API_KEY": "sk-test-123"}
	})
	defer func() { _ = mgr.Close() }()

	events := mgr.Subscribe("proj-1")
	defer mgr.Unsubscribe("proj-1", events)

	res, err := mgr.SendMainInput(context.Background(), MainInputRequest{
		ProjectID:      "proj-1",
		ProjectName:    "order-service",
		ProjectDir:     repo,
		Message:        "修复优惠券并发核销",
		CoordinatorCLI: "pi",
	})
	if err != nil {
		t.Fatalf("SendMainInput failed: %v", err)
	}
	if res.Mode != "started" || res.SessionID != "pi-main-1" {
		t.Fatalf("unexpected start result: %+v", res)
	}

	// Wait until thread_created appears, then send a steer message while turn is still active.
	var sawThreadCreated, sawTurnDone, sawSteer bool
	var fullText strings.Builder
	deadline := time.After(6 * time.Second)
	sentSteer := false
loop:
	for {
		select {
		case ev := <-events:
			switch ev.Type {
			case "text_delta":
				fullText.WriteString(ev.Delta)
			case "thread_created":
				sawThreadCreated = true
				if !sentSteer {
					sentSteer = true
					sRes, sErr := mgr.SendMainInput(context.Background(), MainInputRequest{
						ProjectID:      "proj-1",
						Message:        "补充单测检查",
						CoordinatorCLI: "pi",
					})
					if sErr != nil || sRes.Mode != "steered" {
						t.Fatalf("expected steer while busy, got res=%+v err=%v", sRes, sErr)
					}
					sawSteer = true
				}
			case "turn_done":
				sawTurnDone = true
				break loop
			case "turn_error":
				t.Fatalf("unexpected turn_error: %s", ev.Error)
			}
		case <-deadline:
			t.Fatalf("timed out waiting for turn_done")
		}
	}

	if !sawThreadCreated || !sawTurnDone || !sawSteer {
		t.Fatalf("missing lifecycle milestones: created=%v steer=%v done=%v", sawThreadCreated, sawSteer, sawTurnDone)
	}
	if !strings.Contains(fullText.String(), "已派发执行线程") || !strings.Contains(fullText.String(), "[收到补充:补充单测检查]") {
		t.Fatalf("unexpected streamed text: %q", fullText.String())
	}

	st := mgr.State("proj-1")
	if len(st.Threads) != 1 {
		t.Fatalf("expected 1 persisted execution thread, got %d", len(st.Threads))
	}
	th := st.Threads[0]
	if th.Status != "done" || th.WorktreeMode != "worktree" || len(th.DiffFiles) == 0 || th.DiffFiles[0].Path != "fix_result.txt" {
		t.Fatalf("unexpected execution thread state: %+v", th)
	}
	if !strings.Contains(st.Memory, "CAS") {
		t.Fatalf("expected memory to be persisted, got %q", st.Memory)
	}

	// Verify StopMainSession works cleanly on a running or idle session.
	if err := mgr.StopMainSession(context.Background(), "proj-1"); err != nil {
		t.Fatalf("StopMainSession failed: %v", err)
	}
}

func findHostNodeForTest(t *testing.T) string {
	t.Helper()
	if nodePath := (&Manager{}).findNodeForTest(); nodePath != "" {
		return nodePath
	}
	t.Skip("host node binary not available")
	return ""
}

func (m *Manager) findNodeForTest() string {
	for _, p := range []string{
		os.Getenv("SKYBOT_NODE_BIN"),
		"/opt/homebrew/bin/node",
		"/usr/local/bin/node",
	} {
		if p != "" {
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	if p, err := exec.LookPath("node"); err == nil {
		return p
	}
	return ""
}
