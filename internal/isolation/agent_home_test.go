package isolation

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestINV12ZeroIntrusionThirdPartyAgentHomes verifies that preparing isolated runs
// for claude/codex/gemini/grok never writes to third-party home directories even
// when ~/.claude, ~/.codex, ~/.gemini, ~/.grok are mounted read-only (0555).
func TestINV12ZeroIntrusionThirdPartyAgentHomes(t *testing.T) {
	fakeUserHome := t.TempDir()
	solirHome := filepath.Join(fakeUserHome, ".solir")

	thirdPartyDirs := []string{".claude", ".codex", ".gemini", ".grok"}
	for _, name := range thirdPartyDirs {
		p := filepath.Join(fakeUserHome, name)
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", name, err)
		}
		if err := os.Chmod(p, 0o555); err != nil {
			t.Fatalf("chmod read-only %s: %v", name, err)
		}
		t.Cleanup(func() { _ = os.Chmod(p, 0o755) })
	}

	for _, cli := range []string{"claude", "codex", "agy", "gemini", "grok", "qwen"} {
		prep, err := PrepareEphemeralRun(AgentRunSpec{
			RunID:     "run-" + cli + "-001",
			SolirHome: solirHome,
			CLI:       cli,
			MCPServers: map[string]any{
				"solir-mcp": map[string]any{"command": "solir-mcp"},
			},
			SystemPrompt: "Follow Stave invariants.",
		})
		if err != nil {
			t.Fatalf("PrepareEphemeralRun(%s): %v", cli, err)
		}
		if !strings.HasPrefix(prep.RunDir, solirHome) {
			t.Fatalf("run dir %q escaped solirHome %q", prep.RunDir, solirHome)
		}
		if (cli == "agy" || cli == "qwen") && prep.EnvOverlay["SOLIR_MCP_CONFIG"] != prep.MCPPath {
			t.Fatalf("expected SOLIR_MCP_CONFIG for %s, got %+v", cli, prep.EnvOverlay)
		}
	}

	// Ensure third-party dirs remain completely empty.
	for _, name := range thirdPartyDirs {
		entries, err := os.ReadDir(filepath.Join(fakeUserHome, name))
		if err != nil {
			t.Fatalf("readdir %s: %v", name, err)
		}
		if len(entries) != 0 {
			t.Fatalf("INV-12 violation: third-party dir %s was mutated: %v", name, entries)
		}
	}
}

func TestPrepareEphemeralRunL0Validation(t *testing.T) {
	if _, err := PrepareEphemeralRun(AgentRunSpec{RunID: "../bad", SolirHome: t.TempDir()}); err == nil {
		t.Fatalf("expected invalid runID to fail at L0")
	}
	if _, err := PrepareEphemeralRun(AgentRunSpec{RunID: "run-1", SolirHome: "   "}); err == nil {
		t.Fatalf("expected blank SolirHome to fail at L0")
	}
	home := t.TempDir()
	prep, err := PrepareEphemeralRun(AgentRunSpec{
		RunID:        "  run-clean  ",
		SolirHome:    "  " + home + "  ",
		CLI:          "  CLAUDE  ",
		SystemPrompt: "  keep invariants  ",
	})
	if err != nil {
		t.Fatalf("PrepareEphemeralRun failed: %v", err)
	}
	if !strings.HasPrefix(prep.RunDir, home) || len(prep.CLIArgs) < 2 || prep.CLIArgs[0] != "--settings" {
		t.Fatalf("unexpected normalized PreparedRun: %+v", prep)
	}
	joinedClaudeArgs := strings.Join(prep.CLIArgs, " ")
	if !strings.Contains(joinedClaudeArgs, "--append-system-prompt keep invariants") {
		t.Fatalf("expected --append-system-prompt in claude CLIArgs, got %v", prep.CLIArgs)
	}

	codexPrep, err := PrepareEphemeralRun(AgentRunSpec{
		RunID:     "run-codex-cua",
		SolirHome: home,
		CLI:       "codex",
		MCPServers: map[string]any{
			"cua-driver": map[string]any{
				"command": "/Applications/Solir.app/Contents/Resources/cua-driver",
				"args":    []string{"mcp", "--embedded", "--socket", "/tmp/cua.sock"},
			},
		},
	})
	if err != nil {
		t.Fatalf("PrepareEphemeralRun(codex): %v", err)
	}
	joinedArgs := strings.Join(codexPrep.CLIArgs, " ")
	if !strings.Contains(joinedArgs, `mcp_servers.cua_driver.command=`) || !strings.Contains(joinedArgs, `mcp_servers.cua_driver.args=`) {
		t.Fatalf("expected codex inline mcp_servers flags for cua-driver, got %v", codexPrep.CLIArgs)
	}
	if len(codexPrep.TypedMCPServers) != 1 || codexPrep.TypedMCPServers[0].Name != "cua-driver" {
		t.Fatalf("expected typed MCPServers populated at L0, got %+v", codexPrep.TypedMCPServers)
	}
	if len(codexPrep.TypedMCPServers[0].EnvVars) != 2 {
		t.Fatalf("expected cua-driver envVars defaults, got %+v", codexPrep.TypedMCPServers[0].EnvVars)
	}
}
