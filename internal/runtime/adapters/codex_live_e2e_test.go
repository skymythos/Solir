package adapters

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestCodexLiveAppServerInMacOSSandbox(t *testing.T) {
	if os.Getenv("SOLIR_LIVE_CODEX_E2E") != "1" {
		t.Skip("set SOLIR_LIVE_CODEX_E2E=1 to run live codex-cli 0.177.1 sandbox integration test")
	}
	codexBin := os.Getenv("SOLIR_CODEX_BIN")
	if codexBin == "" {
		codexBin = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
	}
	if _, err := os.Stat(codexBin); err != nil {
		t.Skipf("codex binary not present at %s", codexBin)
	}
	userHome, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(userHome, ".codex", "auth.json")); err != nil {
		t.Skip("host ~/.codex/auth.json not present")
	}

	solirHome := t.TempDir()
	workDir := filepath.Join(t.TempDir(), "repo")
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	layout, err := policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	copied, err := layout.ImportHostAuth(userHome, "default", "codex")
	if err != nil || len(copied) == 0 {
		t.Fatalf("ImportHostAuth(codex) failed: copied=%v err=%v", copied, err)
	}

	proxy, err := sandbox.StartNetworkProxy(policy, func(_ context.Context, host, _ string) (sandbox.GrantScope, error) {
		t.Logf("live codex network proxy requested unknown host: %s (auto-granting once for test)", host)
		return sandbox.ScopeOnce, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if closeErr := proxy.Close(); closeErr != nil {
			t.Errorf("close proxy: %v", closeErr)
		}
	}()

	adapter := NewCodexAppServerAdapter(sandbox.NewDefaultDriver())
	defer func() {
		if closeErr := adapter.Close(); closeErr != nil {
			t.Errorf("close codex adapter: %v", closeErr)
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	var streamed strings.Builder
	res1, err := adapter.RunTurn(ctx, TurnRequest{
		SessionID:          "sess-live-codex-1",
		RunID:              "run-live-1",
		ToolID:             "codex",
		BinaryPath:         codexBin,
		WorkDir:            workDir,
		Prompt:             "Reply with exactly: SOLIR_CODEX_LIVE_1",
		WorkerIsolationKey: "live-e2e",
		ApprovalPolicy:     "on-request",
		EnvUnset:           []string{"CODEX_HOME", "OPENAI_BASE_URL", "OPENAI_API_KEY"},
		ExecSpecBase: sandbox.ExecSpec{
			ProfileID: "default",
			Layout:    layout,
			UserHome:  userHome,
			ProxyURL:  proxy.URL(),
		},
	}, func(ev CanonicalEvent) {
		if ev.Kind == EventTextDelta {
			streamed.WriteString(ev.Text)
		}
	})
	if err != nil {
		t.Fatalf("live codex turn 1 failed: %v", err)
	}
	if !strings.Contains(res1.Text, "SOLIR_CODEX_LIVE_1") || !strings.Contains(streamed.String(), "SOLIR_CODEX_LIVE_1") {
		t.Fatalf("unexpected live codex turn 1 reply: res=%q streamed=%q", res1.Text, streamed.String())
	}
	if !adapter.HasThread("sess-live-codex-1") {
		t.Fatal("expected warm cached codex thread after turn 1")
	}

	res2, err := adapter.RunTurn(ctx, TurnRequest{
		SessionID:          "sess-live-codex-1",
		RunID:              "run-live-2",
		ToolID:             "codex",
		BinaryPath:         codexBin,
		WorkDir:            workDir,
		Prompt:             "Now reply with the exact token from my previous turn plus _OK (no extra words).",
		WorkerIsolationKey: "live-e2e",
		ApprovalPolicy:     "on-request",
		EnvUnset:           []string{"CODEX_HOME", "OPENAI_BASE_URL", "OPENAI_API_KEY"},
		ExecSpecBase: sandbox.ExecSpec{
			ProfileID: "default",
			Layout:    layout,
			UserHome:  userHome,
			ProxyURL:  proxy.URL(),
		},
	}, nil)
	if err != nil {
		t.Fatalf("live codex turn 2 failed: %v", err)
	}
	if !strings.Contains(res2.Text, "SOLIR_CODEX_LIVE_1_OK") {
		t.Fatalf("expected warm multi-turn memory in turn 2, got %q", res2.Text)
	}
	t.Logf("LIVE CODEX E2E OK: turn1=%q (in=%d out=%d ctx=%d), turn2=%q", res1.Text, res1.InputTokens, res1.OutputTokens, res1.ContextWindow, res2.Text)
}
