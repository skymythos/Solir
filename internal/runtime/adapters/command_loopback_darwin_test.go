package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func commandLoopbackRequest(t *testing.T, tool, mode string) TurnRequest {
	t.Helper()
	if os.Getenv("SOLIR_RUNTIME_LOOPBACK_E2E") != "1" {
		t.Skip("set SOLIR_RUNTIME_LOOPBACK_E2E=1 and the corresponding SOLIR_<TOOL>_BIN for offline CLI verification")
	}
	binary := os.Getenv("SOLIR_" + strings.ToUpper(tool) + "_BIN")
	if !filepath.IsAbs(binary) {
		t.Fatal("expected an absolute provider binary path")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	_, layout := temporaryAgentProfile(t)
	r := TurnRequest{
		SessionID: "probe", RunID: "local", ToolID: tool, BinaryPath: binary, WorkDir: t.TempDir(),
		Prompt: "Run make docs-check once, then respond with fixture_ok.", Prediction: PredictionOff,
		ExecSpecBase: sandbox.ExecSpec{ProfileID: "default", Layout: layout, UserHome: home},
	}
	grant := RunPermission{Mode: mode, Target: "isolated-probe", Revision: 1}
	grant.Configure(&r, "standard", WorkspaceScope{Mode: "write"})
	grant.ScopeWorker(&r)
	return r
}

func TestRuntimeLoopbackAntigravity(t *testing.T) {
	r := commandLoopbackRequest(t, "agy", "auto")
	parsed, err := parseTurnRequest(r, nil)
	if err != nil {
		t.Fatal(err)
	}
	pool := NewACPPool(sandbox.NewDefaultDriver())
	t.Cleanup(func() {
		if err := pool.Close(); err != nil {
			t.Error(err)
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	worker, err := pool.acquireWorker(ctx, &parsed)
	if err != nil {
		t.Fatal(err)
	}
	if worker.Broken() || !pool.HasResidentWorker("agy") {
		t.Fatal("Antigravity did not complete ACP initialization")
	}
	t.Log("Installed Antigravity acknowledged the sandboxed ACP initialize request without a session or model call")
}

func streamLocalEvent(w http.ResponseWriter, event string, payload map[string]any) error {
	payload["type"] = event
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
	return err
}

func localClaudeMessage(w http.ResponseWriter, index int32) error {
	msg := map[string]any{"id": fmt.Sprintf("msg_local_%d", index), "role": "assistant", "type": "message", "model": "claude-sonnet-4-6", "content": []any{}, "stop_reason": nil, "stop_sequence": nil, "usage": map[string]int{"input_tokens": 4, "output_tokens": 1}}
	if err := streamLocalEvent(w, "message_start", map[string]any{"message": msg}); err != nil {
		return err
	}
	block := map[string]any{"type": "text", "text": ""}
	delta := map[string]any{"type": "text_delta", "text": "fixture_ok"}
	stop := "end_turn"
	if index == 1 {
		block = map[string]any{"type": "tool_use", "id": "toolu_local_docs", "name": "Bash", "input": map[string]any{}}
		delta = map[string]any{"type": "input_json_delta", "partial_json": `{"command":"make docs-check","description":"Check documentation"}`}
		stop = "tool_use"
	}
	if err := streamLocalEvent(w, "content_block_start", map[string]any{"index": 0, "content_block": block}); err != nil {
		return err
	}
	if err := streamLocalEvent(w, "content_block_delta", map[string]any{"index": 0, "delta": delta}); err != nil {
		return err
	}
	if err := streamLocalEvent(w, "content_block_stop", map[string]any{"index": 0}); err != nil {
		return err
	}
	if err := streamLocalEvent(w, "message_delta", map[string]any{"delta": map[string]any{"stop_reason": stop, "stop_sequence": nil}, "usage": map[string]int{"output_tokens": 8}}); err != nil {
		return err
	}
	return streamLocalEvent(w, "message_stop", map[string]any{})
}

func claudeCommandLoopback(t *testing.T, r *TurnRequest, calls *atomic.Int32) *ClaudeAdapter {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/v1/messages" || req.Method != http.MethodPost {
			http.NotFound(w, req)
			return
		}
		var data struct {
			Stream bool `json:"stream"`
		}
		if json.NewDecoder(req.Body).Decode(&data) != nil || !data.Stream {
			http.Error(w, "stream required", 400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if err := localClaudeMessage(w, calls.Add(1)); err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(srv.Close)
	r.Model = "claude-sonnet-4-6"
	r.Env = map[string]string{
		"CLAUDE_CONFIG_DIR":                        filepath.Join(r.ExecSpecBase.Layout.ProfileHome("default"), ".claude"),
		"ANTHROPIC_BASE_URL":                       srv.URL,
		"ANTHROPIC_AUTH_TOKEN":                     "local-only-fixture",
		"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
		"DISABLE_AUTOUPDATER":                      "1",
		"CLAUDE_CODE_DISABLE_BACKGROUND_TASKS":     "1",
		"CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY":      "1",
	}

	adapter := NewClaudeAdapter(sandbox.NewDefaultDriver())
	t.Cleanup(func() {
		if err := adapter.Close(); err != nil {
			t.Error(err)
		}
	})
	return adapter
}

func codexCommandLoopback(t *testing.T, r *TurnRequest, calls *atomic.Int32) *CodexAppServerAdapter {
	t.Helper()
	fallback := new(loopbackRequests)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/v1/responses" || req.Method != http.MethodPost {
			http.NotFound(w, req)
			return
		}
		if calls.Add(1) > 1 {
			fallback.ServeHTTP(w, req)
			return
		}
		var data struct {
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		}
		if err := json.NewDecoder(req.Body).Decode(&data); err != nil {
			t.Error(err)
			http.Error(w, "invalid data", 400)
			return
		}
		tool := ""
		for _, d := range data.Tools {
			if d.Name == "shell_command" || d.Name == "exec_command" {
				tool = d.Name
				break
			}
		}
		if tool == "" {
			t.Errorf("no shell command available from %v", data.Tools)
			http.Error(w, "shell unconfigured", 400)
			return
		}
		arg := "command"
		if tool == "exec_command" {
			arg = "cmd"
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if _, err := fmt.Fprintf(w, `event: response.created
data: {"type":"response.created","response":{"id":"resp_command","status":"in_progress","output":[]}}

event: response.output_item.done
data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","name":"%s","call_id":"cmd_local","arguments":"{\"%s\":\"make docs-check\"}","status":"completed"}}

event: response.completed
data: {"type":"response.completed","response":{"id":"resp_command","status":"completed","usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}

`, tool, arg); err != nil {
			t.Error(err)
		}
	}))
	t.Cleanup(server.Close)
	profile := localCodexProfile(t, r.ExecSpecBase.Layout, server.URL, "")
	r.Env = map[string]string{"CODEX_HOME": profile}
	r.Model = "gpt-5.3-codex"

	return newLoopbackAdapter(t)
}

func verifyFixtureBoundary(t *testing.T, dir string) {
	t.Helper()
	sentinel := filepath.Join(filepath.Dir(dir), "outside-marker")
	if err := os.WriteFile(sentinel, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	script := "docs-check:\n\t@if (echo changed > ../outside-marker) 2>/dev/null; then exit 77; fi\n\t@echo checked >> proof.txt\n"
	if err := os.WriteFile(filepath.Join(dir, "Makefile"), []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		text, err := os.ReadFile(sentinel)
		if err != nil || string(text) != "untouched" {
			t.Fatalf("sibling file changed: %q, %v", text, err)
		}
		t.Log("Host-owned file outside worktree still unchanged")
	})
}

func TestRuntimeLoopbackCommands(t *testing.T) {
	for _, tool := range []string{"claude", "codex"} {
		for _, mode := range []string{"auto", "full"} {
			t.Run(tool+"/"+mode, func(t *testing.T) { runLoopbackCommand(t, tool, mode) })
		}
	}
}

func runLoopbackCommand(t *testing.T, tool, mode string) {
	t.Helper()
	req := commandLoopbackRequest(t, tool, mode)
	verifyFixtureBoundary(t, req.WorkDir)
	var calls, approvals atomic.Int32
	var adapter StructuredAdapter
	switch tool {
	case "codex":
		adapter = codexCommandLoopback(t, &req, &calls)
	case "claude":
		adapter = claudeCommandLoopback(t, &req, &calls)
	default:
		t.Fatalf("unsupported loopback tool %q", tool)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	scope := PermissionScope{ToolID: tool, Mode: mode, Local: true, WorkDir: req.WorkDir, UserHome: req.ExecSpecBase.UserHome}
	result, err := adapter.RunTurn(ctx, req, func(event CanonicalEvent) {
		if event.Approval == nil {
			return
		}
		prompt := *event.Approval
		if approvals.Add(1) != 1 || !prompt.VerifiedCommand || !loopbackDocsCommand(prompt.Target) {
			t.Error("unexpected or unverified command request")
			cancel()
			return
		}
		if err := verifyCommandDecision(scope, prompt); err != nil {
			t.Error(err)
			cancel()
			return
		}
		if err := adapter.RespondApproval(req.SessionID, prompt.RequestID, "accept"); err != nil {
			t.Error(err)
			cancel()
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	proof, err := os.ReadFile(filepath.Join(req.WorkDir, "proof.txt"))
	if err != nil || result.Text != "fixture_ok" || string(proof) != "checked\n" || approvals.Load() != 1 || calls.Load() != 2 {
		t.Fatalf("unexpected command result: response %q, proof %q (%v), requests %d, model calls %d", result.Text, proof, err, approvals.Load(), calls.Load())
	}
	t.Logf("%s %s: two local model responses, one verified callback, human decision required=%t, one execution", tool, mode, mode == "auto")
}

func verifyCommandDecision(scope PermissionScope, prompt ApprovalPrompt) error {
	if _, err := os.Stat(filepath.Join(scope.WorkDir, "proof.txt")); !errors.Is(err, os.ErrNotExist) {
		return errors.New("command ran before host authorization or the proof was not observable")
	}
	assessment := scope.Assess(prompt)
	if assessment.Allows(prompt.ActionKind(), prompt.Target) != (scope.Mode == "full") {
		return fmt.Errorf("wrong command policy for %s/%s", scope.ToolID, scope.Mode)
	}
	return nil
}

func loopbackDocsCommand(command string) bool {
	switch command {
	case "make docs-check", "/bin/zsh -lc 'make docs-check'", "/bin/bash -lc 'make docs-check'", "/bin/sh -lc 'make docs-check'":
		return true
	}
	return false
}

func TestClaudeLaunchResolvesOnlyPermittedBinaries(t *testing.T) {
	root := t.TempDir()
	makeLink := func(name, target string) string {
		path := filepath.Join(root, name)
		if err := os.Symlink(target, path); err != nil {
			t.Fatal(err)
		}
		return path
	}
	binary := filepath.Join(root, "claude.exe")
	if err := os.WriteFile(binary, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	alias := makeLink("claude", makeLink("shim", binary))
	spec := sandbox.ExecSpec{Binary: alias, UserHome: root}
	want, err := filepath.EvalSymlinks(binary)
	if err != nil {
		t.Fatal(err)
	}
	if launch := claudeLaunchSpec(spec); launch.Binary != want || len(launch.Grants) != 0 || launch.AllowDirect {
		t.Fatalf("unexpected launch scope: %s", launch.Binary)
	}
	for _, name := range []string{"missing", ".ssh"} {
		if name == ".ssh" {
			if err := os.Mkdir(filepath.Join(root, name), 0700); err != nil {
				t.Fatal(err)
			}
		}
		spec.Binary = makeLink("alias-"+name, filepath.Join(root, name))
		if launch := claudeLaunchSpec(spec); launch.Binary != spec.Binary {
			t.Fatalf("retargeted alias for %s", name)
		}
	}
}
