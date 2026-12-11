package piruntime

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestBridgeAuthAndToolExecution(t *testing.T) {
	tools := []ToolDef{
		{
			Name:        "project_list_threads",
			Label:       "List threads",
			Description: "List threads",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
		},
	}
	br, err := StartBridge(tools, func(_ context.Context, _ string, name string, input json.RawMessage) (ToolResult, error) {
		return TextToolResult("called:"+name+":"+string(input), map[string]any{"ok": true}), nil
	})
	if err != nil {
		t.Fatalf("StartBridge failed: %v", err)
	}
	defer func() { _ = br.Close() }()

	resp, err := http.Get(br.URL + "/tools")
	if err != nil {
		t.Fatalf("GET /tools failed: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without bearer token, got %d", resp.StatusCode)
	}

	req, _ := http.NewRequest(http.MethodGet, br.URL+"/tools", nil)
	req.Header.Set("Authorization", "Bearer "+br.Token)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("authorized GET /tools failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "project_list_threads") {
		t.Fatalf("unexpected /tools response (%d): %s", resp.StatusCode, string(body))
	}

	req, _ = http.NewRequest(http.MethodPost, br.URL+"/tool", strings.NewReader(`{"id":"c1","name":"project_list_threads","input":{"a":1}}`))
	req.Header.Set("Authorization", "Bearer "+br.Token)
	req.Header.Set("Content-Type", "application/json")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST /tool failed: %v", err)
	}
	body, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	var res ToolResult
	if resp.StatusCode != http.StatusOK || json.Unmarshal(body, &res) != nil || len(res.Content) == 0 || res.Content[0].Text != `called:project_list_threads:{"a":1}` {
		t.Fatalf("unexpected /tool response (%d): %s", resp.StatusCode, string(body))
	}
}

func TestRPCClientLifecycleWithMockScript(t *testing.T) {
	info := Resolve(context.Background(), t.TempDir(), nil)
	if info.NodePath == "" {
		t.Skip("node not found in test environment")
	}

	tmpDir := t.TempDir()
	mockPi := filepath.Join(tmpDir, "mock-pi.mjs")
	mockSrc := `
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { request } from "node:http";

const bridgeUrl = process.env.SKYBOT_PI_BRIDGE_URL;
const bridgeToken = process.env.SKYBOT_PI_BRIDGE_TOKEN;

function emit(obj) {
  stdout.write(JSON.stringify(obj) + "\n");
}

function callTool(name, input) {
  return new Promise((resolve, reject) => {
    const u = new URL(bridgeUrl + "/tool");
    const body = JSON.stringify({ id: "t1", name, input });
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

emit({ type: "extension_ui_request", id: "ready-1", method: "notify", message: "skybot_pi_bridge_ready" });

let isStreaming = false;
let toolDone = false;
let steered = false;

function maybeFinishTurn() {
  if (!isStreaming || !toolDone || !steered) {
    return;
  }
  isStreaming = false;
  emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Done." } });
  emit({ type: "agent_end" });
  emit({ type: "agent_settled" });
}

const rl = createInterface({ input: stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  if (cmd.type === "get_state") {
    emit({ id: cmd.id, type: "response", command: "get_state", success: true, data: { sessionId: "sess-1", isStreaming } });
  } else if (cmd.type === "get_available_models") {
    emit({ id: cmd.id, type: "response", command: "get_available_models", success: true, data: { models: [{ provider: "anthropic", id: "claude-sonnet-4-5" }] } });
  } else if (cmd.type === "prompt") {
    isStreaming = true;
    toolDone = false;
    steered = false;
    emit({ id: cmd.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    emit({ type: "agent_start" });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Coordinating..." } });
    emit({ type: "tool_execution_start", toolCallId: "tc-1", toolName: "project_dispatch_thread", args: { title: "fix bug" } });
    const toolRes = await callTool("project_dispatch_thread", { title: "fix bug" });
    emit({ type: "tool_execution_end", toolCallId: "tc-1", toolName: "project_dispatch_thread", result: toolRes, isError: false });
    toolDone = true;
    maybeFinishTurn();
  } else if (cmd.type === "steer") {
    emit({ id: cmd.id, type: "response", command: "steer", success: true });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "[steered:" + cmd.message + "]" } });
    steered = true;
    maybeFinishTurn();
  } else if (cmd.type === "abort") {
    isStreaming = false;
    emit({ id: cmd.id, type: "response", command: "abort", success: true });
    emit({ type: "agent_end" });
    emit({ type: "agent_settled" });
  }
});
`
	if err := os.WriteFile(mockPi, []byte(mockSrc), 0o755); err != nil {
		t.Fatal(err)
	}

	br, err := StartBridge([]ToolDef{{Name: "project_dispatch_thread", Label: "Dispatch", Description: "dispatch", Parameters: map[string]any{"type": "object"}}},
		func(_ context.Context, _ string, name string, _ json.RawMessage) (ToolResult, error) {
			return TextToolResult("dispatched "+name, nil), nil
		})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = br.Close() }()

	var mu sync.Mutex
	var deltas strings.Builder
	var sawToolEnd bool
	startedCh := make(chan struct{}, 1)
	client, err := StartClient(context.Background(), StartConfig{
		NodePath:    info.NodePath,
		PiCLIPath:   mockPi,
		Cwd:         tmpDir,
		BridgeURL:   br.URL,
		BridgeToken: br.Token,
		OnEvent: func(ev Event) {
			if ev.Type == "agent_start" {
				select {
				case startedCh <- struct{}{}:
				default:
				}
			}
			mu.Lock()
			defer mu.Unlock()
			if ev.Type == "message_update" {
				var ame struct {
					Type  string `json:"type"`
					Delta string `json:"delta"`
				}
				if json.Unmarshal(ev.AssistantMessageEvent, &ame) == nil && ame.Type == "text_delta" {
					deltas.WriteString(ame.Delta)
				}
			}
			if ev.Type == "tool_execution_end" {
				sawToolEnd = true
			}
		},
	})
	if err != nil {
		t.Fatalf("StartClient failed: %v", err)
	}
	defer func() { _ = client.Close() }()

	st, err := client.GetState(context.Background())
	if err != nil || st.SessionID != "sess-1" {
		t.Fatalf("GetState unexpected: st=%+v err=%v", st, err)
	}

	models, err := client.GetAvailableModels(context.Background())
	if err != nil || len(models) != 1 || models[0].ID != "claude-sonnet-4-5" {
		t.Fatalf("GetAvailableModels unexpected: models=%+v err=%v", models, err)
	}

	promptDone := make(chan error, 1)
	go func() {
		promptDone <- client.Prompt(context.Background(), "hello")
	}()

	select {
	case <-startedCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for agent_start before steering")
	}
	if err := client.Steer(context.Background(), "extra constraint"); err != nil {
		t.Fatalf("Steer failed: %v", err)
	}
	if err := <-promptDone; err != nil {
		t.Fatalf("Prompt failed: %v", err)
	}

	mu.Lock()
	gotText := deltas.String()
	gotToolEnd := sawToolEnd
	mu.Unlock()
	if !gotToolEnd || !strings.Contains(gotText, "Coordinating...") || !strings.Contains(gotText, "[steered:extra constraint]") || !strings.Contains(gotText, "Done.") {
		t.Fatalf("unexpected events: text=%q sawToolEnd=%v", gotText, gotToolEnd)
	}

	if err := client.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}
}

func TestRealPiHandshakeSmoke(t *testing.T) {
	tempHome := t.TempDir()
	info := Resolve(context.Background(), tempHome, nil)
	if !info.Available || info.ExtensionPath == "" {
		t.Skipf("bundled Pi runtime not available in test env: %s", info.Message)
	}

	br, err := StartBridge([]ToolDef{
		{
			Name:        "project_list_threads",
			Label:       "List threads",
			Description: "List threads in the active Solir project.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
		},
	}, func(_ context.Context, _ string, name string, _ json.RawMessage) (ToolResult, error) {
		return TextToolResult("[]", map[string]any{"tool": name}), nil
	})
	if err != nil {
		t.Fatalf("StartBridge failed: %v", err)
	}
	defer func() { _ = br.Close() }()

	workDir := t.TempDir()
	sessionDir := filepath.Join(tempHome, "sessions")
	_ = os.MkdirAll(sessionDir, 0o755)
	client, err := StartClient(context.Background(), StartConfig{
		NodePath:      info.NodePath,
		PiCLIPath:     info.PiCLIPath,
		ExtensionPath: info.ExtensionPath,
		PromptPath:    info.PromptPath,
		SessionDir:    sessionDir,
		Cwd:           workDir,
		Env: map[string]string{
			"PI_CODING_AGENT_DIR": filepath.Join(tempHome, "pi-agent"),
		},
		BridgeURL:   br.URL,
		BridgeToken: br.Token,
	})
	if err != nil {
		t.Fatalf("real Pi StartClient failed: %v", err)
	}
	defer func() { _ = client.Close() }()

	snap, err := client.GetState(context.Background())
	if err != nil {
		t.Fatalf("real Pi get_state failed: %v", err)
	}
	if snap.SessionID == "" {
		t.Fatalf("expected non-empty Pi sessionId, got %+v", snap)
	}
	if err := client.Close(); err != nil {
		t.Fatalf("real Pi Close failed: %v", err)
	}
}

func TestParseStartConfigL0Validation(t *testing.T) {
	if _, err := parseStartConfig(StartConfig{PiCLIPath: "   "}); err == nil {
		t.Fatalf("expected blank PiCLIPath to fail at L0")
	}
	if _, err := parseStartConfig(StartConfig{PiCLIPath: "/tmp/pi.mjs", NodePath: "  "}); err == nil {
		t.Fatalf("expected js PiCLIPath without NodePath to fail at L0")
	}
	cfg, err := parseStartConfig(StartConfig{PiCLIPath: "  /tmp/pi.mjs  ", NodePath: "  /usr/bin/node  "})
	if err != nil {
		t.Fatalf("parseStartConfig failed: %v", err)
	}
	if cfg.piCLIPath != "/tmp/pi.mjs" || cfg.nodePath != "/usr/bin/node" || !cfg.usesNode {
		t.Fatalf("unexpected parsed StartConfig: %+v", cfg)
	}
}
