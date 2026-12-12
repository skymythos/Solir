package localenv

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func mustWriteTestFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func mustValidDiscoveryGrant(t *testing.T, solirHome, userHome string) sandbox.DiscoveryGrant {
	t.Helper()
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("open policy store: %v", err)
	}
	if _, err := policy.SetDiscovery(true, true); err != nil {
		t.Fatalf("enable discovery: %v", err)
	}
	grant, ok := policy.DiscoveryGrant()
	if !ok {
		t.Fatal("expected valid discovery grant after opt-in")
	}
	return grant
}

func seedSyntheticCLIHome(t *testing.T, userHome string) {
	t.Helper()
	longClaudeMD := "# Claude Workspace Rules\n\n" + strings.Repeat("Always run deterministic verification before shipping changes. ", 5)
	mustWriteTestFile(t, filepath.Join(userHome, ".claude", "CLAUDE.md"), longClaudeMD)
	mustWriteTestFile(t, filepath.Join(userHome, ".claude.json"), `{
  "mcpServers": {
    "github-mcp": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"]
    }
  }
}`)
	mustWriteTestFile(t, filepath.Join(userHome, ".claude", "settings.json"), `{
  "mcpServers": {
    "docs-mcp": {
      "url": "https://docs.example.com/mcp"
    }
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "name": "bash-guard",
            "command": "/usr/local/bin/bash-guard.sh",
            "args": ["--strict"]
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "name": "post-audit",
        "command": "echo",
        "args": ["audited"]
      }
    ]
  }
}`)
	mustWriteTestFile(
		t,
		filepath.Join(userHome, ".claude", "skills", "my-skill", "SKILL.md"),
		"---\nname: my-skill\ndescription: Verify local changes before commit\n---\n- Run unit tests\n",
	)
	mustWriteTestFile(
		t,
		filepath.Join(userHome, ".claude", "projects", "demo", "memory", "notes.md"),
		"# Demo Memory\nRemember zero-port UDS daemon architecture.\n",
	)
	mustWriteTestFile(
		t,
		filepath.Join(userHome, ".codex", "AGENTS.md"),
		"# Codex Agent Guidelines\nPrefer small pure functions.\n",
	)
	mustWriteTestFile(t, filepath.Join(userHome, ".codex", "config.toml"), `
[mcp_servers.codex_fs]
command = "uvx"

[[hooks]]
name = "codex-precheck"
event = "PreToolUse"
command = "/usr/local/bin/codex-check"
args = ["--verify", "--json"]
`)
	mustWriteTestFile(t, filepath.Join(userHome, ".codex", "hooks.json"), `[
  {
    "name": "codex-notify",
    "event": "Stop",
    "command": "echo",
    "args": ["done"]
  }
]`)
	mustWriteTestFile(
		t,
		filepath.Join(userHome, ".codex", "skills", "codex-skill", "SKILL.md"),
		"---\nname: codex-skill\ndescription: Codex review checklist\n---\n- Check invariants\n",
	)
}

func TestConfigImportFailsClosedWithoutDiscoveryGrant(t *testing.T) {
	userHome := t.TempDir()
	solirHome := t.TempDir()
	projectDir := t.TempDir()
	seedSyntheticCLIHome(t, userHome)

	var invalidGrant sandbox.DiscoveryGrant
	preview := PreviewConfigImport(userHome, solirHome, nil, invalidGrant)
	if preview.DiscoveryGranted {
		t.Fatal("expected DiscoveryGranted=false with invalid grant")
	}
	if len(preview.Candidates) != 0 {
		t.Fatalf("expected 0 candidates with invalid grant, got %d", len(preview.Candidates))
	}

	resp, err := ApplyConfigImport(userHome, solirHome, projectDir, nil, invalidGrant)
	if err == nil {
		t.Fatalf("expected error from ApplyConfigImport with invalid grant, got resp=%+v", resp)
	}
	if !strings.Contains(err.Error(), "host discovery grant is required") {
		t.Fatalf("unexpected error message: %v", err)
	}
	if _, statErr := os.Stat(importedConfigsPath(solirHome)); !os.IsNotExist(statErr) {
		t.Fatalf("expected no imported_configs.json written when grant is invalid, statErr=%v", statErr)
	}
	if _, statErr := os.Stat(importedHooksPath(solirHome)); !os.IsNotExist(statErr) {
		t.Fatalf("expected no imported_hooks.json written when grant is invalid, statErr=%v", statErr)
	}

	validGrant := mustValidDiscoveryGrant(t, solirHome, userHome)
	emptyHomePreview := PreviewConfigImport("   ", solirHome, nil, validGrant)
	if emptyHomePreview.DiscoveryGranted || len(emptyHomePreview.Candidates) != 0 {
		t.Fatalf("expected fail-closed preview for empty userHome, got %+v", emptyHomePreview)
	}
}

func TestPreviewAndApplyConfigImportEndToEnd(t *testing.T) {
	userHome := t.TempDir()
	solirHome := t.TempDir()
	projectDir := t.TempDir()
	seedSyntheticCLIHome(t, userHome)
	grant := mustValidDiscoveryGrant(t, solirHome, userHome)

	preview := PreviewConfigImport(userHome, solirHome, nil, grant)
	if !preview.DiscoveryGranted {
		t.Fatal("expected DiscoveryGranted=true with valid grant")
	}

	byID := make(map[string]*clefpb.ConfigImportCandidate, len(preview.Candidates))
	for _, cand := range preview.Candidates {
		byID[cand.Id] = cand
		if cand.AlreadyImported {
			t.Fatalf("expected AlreadyImported=false before apply for %s", cand.Id)
		}
		if len([]rune(cand.Preview)) > maxImportPreviewRunes {
			t.Fatalf("preview exceeded %d runes for %s: %d", maxImportPreviewRunes, cand.Id, len([]rune(cand.Preview)))
		}
		if strings.ContainsAny(cand.Preview, "\n\r") {
			t.Fatalf("preview must be single-line for %s: %q", cand.Id, cand.Preview)
		}
		if cand.ContentSha256 == "" {
			t.Fatalf("expected non-empty ContentSha256 for %s", cand.Id)
		}
		wantTrust := cand.Category == importCategoryHook
		if cand.RequiresTrustApproval != wantTrust {
			t.Fatalf("candidate %s RequiresTrustApproval=%v, want %v", cand.Id, cand.RequiresTrustApproval, wantTrust)
		}
	}

	expectedIDs := []string{
		"import:claude:agents_md:claude-md",
		"import:claude:hook:bash-guard",
		"import:claude:hook:post-audit",
		"import:claude:mcp_server:docs-mcp",
		"import:claude:mcp_server:github-mcp",
		"import:claude:memory:demo-notes-md",
		"import:claude:skill:my-skill",
		"import:codex:agents_md:agents-md",
		"import:codex:hook:codex-notify",
		"import:codex:hook:codex-precheck",
		"import:codex:mcp_server:codex-fs",
		"import:codex:skill:codex-skill",
	}
	if len(preview.Candidates) != len(expectedIDs) {
		t.Fatalf("got %d candidates, want %d: %+v", len(preview.Candidates), len(expectedIDs), preview.Candidates)
	}
	for i, wantID := range expectedIDs {
		if preview.Candidates[i].Id != wantID {
			t.Fatalf("candidate[%d].Id = %q, want %q (deterministic sort mismatch)", i, preview.Candidates[i].Id, wantID)
		}
	}

	claudeOnly := PreviewConfigImport(userHome, solirHome, []string{"claude"}, grant)
	for _, cand := range claudeOnly.Candidates {
		if cand.Source != configSourceClaude {
			t.Fatalf("expected only claude candidates, got %s", cand.Source)
		}
	}
	codexOnly := PreviewConfigImport(userHome, solirHome, []string{"codex"}, grant)
	for _, cand := range codexOnly.Candidates {
		if cand.Source != configSourceCodex {
			t.Fatalf("expected only codex candidates, got %s", cand.Source)
		}
	}

	applyResp, err := ApplyConfigImport(userHome, solirHome, projectDir, nil, grant)
	if err != nil {
		t.Fatalf("ApplyConfigImport failed: %v", err)
	}
	if int(applyResp.ImportedCount) != len(expectedIDs) {
		t.Fatalf("ImportedCount=%d, want %d", applyResp.ImportedCount, len(expectedIDs))
	}
	if applyResp.SkippedCount != 0 {
		t.Fatalf("SkippedCount=%d, want 0", applyResp.SkippedCount)
	}
	if !slices.Equal(applyResp.ImportedIds, expectedIDs) {
		t.Fatalf("ImportedIds=%v, want %v", applyResp.ImportedIds, expectedIDs)
	}

	verifyImportedMarkdownCopies(t, userHome, solirHome, projectDir)
	verifyImportedHooksAndWarnings(t, solirHome, applyResp.Warnings)
	verifyImportedConfigsManifest(t, solirHome, expectedIDs)

	if _, statErr := os.Stat(filepath.Join(solirHome, "meta", "trust_ledger.json")); !os.IsNotExist(statErr) {
		t.Fatalf("ApplyConfigImport must never auto-trust hooks in trust_ledger.json, statErr=%v", statErr)
	}

	afterPreview := PreviewConfigImport(userHome, solirHome, nil, grant)
	for _, cand := range afterPreview.Candidates {
		if !cand.AlreadyImported {
			t.Fatalf("expected AlreadyImported=true after apply for %s", cand.Id)
		}
	}

	secondApply, err := ApplyConfigImport(userHome, solirHome, projectDir, nil, grant)
	if err != nil {
		t.Fatalf("second ApplyConfigImport failed: %v", err)
	}
	if secondApply.ImportedCount != 0 || int(secondApply.SkippedCount) != len(expectedIDs) {
		t.Fatalf("expected idempotent second apply (0 imported, %d skipped), got %+v", len(expectedIDs), secondApply)
	}
}

func verifyImportedMarkdownCopies(t *testing.T, userHome, solirHome, projectDir string) {
	t.Helper()
	checks := []struct {
		srcPath     string
		solirDest   string
		projectDest string
	}{
		{
			srcPath:     filepath.Join(userHome, ".claude", "CLAUDE.md"),
			solirDest:   filepath.Join(solirHome, "imported", "claude", "agents_md", "claude.md"),
			projectDest: filepath.Join(projectDir, ".solir", "imported", "claude.md"),
		},
		{
			srcPath:     filepath.Join(userHome, ".codex", "AGENTS.md"),
			solirDest:   filepath.Join(solirHome, "imported", "codex", "agents_md", "agents.md"),
			projectDest: filepath.Join(projectDir, ".solir", "imported", "agents.md"),
		},
		{
			srcPath:     filepath.Join(userHome, ".claude", "projects", "demo", "memory", "notes.md"),
			solirDest:   filepath.Join(solirHome, "imported", "claude", "memory", "demo-notes.md"),
			projectDest: filepath.Join(projectDir, ".solir", "imported", "demo-notes.md"),
		},
	}
	for _, tc := range checks {
		wantBytes, err := os.ReadFile(tc.srcPath)
		if err != nil {
			t.Fatalf("read source %s: %v", tc.srcPath, err)
		}
		for _, dest := range []string{tc.solirDest, tc.projectDest} {
			gotBytes, err := os.ReadFile(dest)
			if err != nil {
				t.Fatalf("read copied markdown %s: %v", dest, err)
			}
			if auth.ComputeContentSHA256(gotBytes) != auth.ComputeContentSHA256(wantBytes) {
				t.Fatalf("copied markdown %s content mismatch", dest)
			}
			info, err := os.Stat(dest)
			if err != nil {
				t.Fatalf("stat %s: %v", dest, err)
			}
			if info.Mode().Perm() != 0o600 {
				t.Fatalf("expected 0600 permissions on %s, got %o", dest, info.Mode().Perm())
			}
		}
	}
}

func verifyImportedHooksAndWarnings(t *testing.T, solirHome string, warnings []string) {
	t.Helper()
	hooksPath := importedHooksPath(solirHome)
	info, err := os.Stat(hooksPath)
	if err != nil {
		t.Fatalf("stat imported_hooks.json: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 on imported_hooks.json, got %o", info.Mode().Perm())
	}
	raw, err := os.ReadFile(hooksPath)
	if err != nil {
		t.Fatalf("read imported_hooks.json: %v", err)
	}
	var hooks []importedHookRecord
	if err := json.Unmarshal(raw, &hooks); err != nil {
		t.Fatalf("unmarshal imported_hooks.json: %v", err)
	}
	if len(hooks) != 4 {
		t.Fatalf("expected 4 imported hooks, got %d: %+v", len(hooks), hooks)
	}
	byName := make(map[string]importedHookRecord, len(hooks))
	for _, h := range hooks {
		byName[h.Name] = h
		if !h.Enabled {
			t.Fatalf("expected hook %s enabled=true", h.ID)
		}
		if h.SourcePath == "" || h.Command == "" || h.Event == "" {
			t.Fatalf("hook %+v missing required fields", h)
		}
		wantWarn := fmt.Sprintf("imported hook %s requires explicit trust approval before execution", h.Name)
		if !slices.Contains(warnings, wantWarn) {
			t.Fatalf("expected trust approval warning %q in %v", wantWarn, warnings)
		}
	}
	if !slices.Equal(byName["codex-precheck"].Args, []string{"--verify", "--json"}) {
		t.Fatalf("expected codex-precheck args [--verify --json], got %v", byName["codex-precheck"].Args)
	}
	if !slices.Equal(byName["bash-guard"].Args, []string{"--strict"}) {
		t.Fatalf("expected bash-guard args [--strict], got %v", byName["bash-guard"].Args)
	}
	if byName["bash-guard"].Matcher != "Bash" {
		t.Fatalf("expected bash-guard matcher Bash, got %q", byName["bash-guard"].Matcher)
	}
}

func verifyImportedConfigsManifest(t *testing.T, solirHome string, expectedIDs []string) {
	t.Helper()
	manifestPath := importedConfigsPath(solirHome)
	info, err := os.Stat(manifestPath)
	if err != nil {
		t.Fatalf("stat imported_configs.json: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 on imported_configs.json, got %o", info.Mode().Perm())
	}
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatalf("read imported_configs.json: %v", err)
	}
	var manifest importedConfigManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("unmarshal imported_configs.json: %v", err)
	}
	for _, id := range expectedIDs {
		if _, ok := manifest.Entries[id]; !ok {
			t.Fatalf("expected %s in imported_configs.json manifest", id)
		}
	}
}

func TestConfigImportSelectiveAndContentChangeAndMemoryCap(t *testing.T) {
	userHome := t.TempDir()
	solirHome := t.TempDir()
	grant := mustValidDiscoveryGrant(t, solirHome, userHome)

	claudeMDPath := filepath.Join(userHome, ".claude", "CLAUDE.md")
	mustWriteTestFile(t, claudeMDPath, "# v1 rules\n")
	for i := range 60 {
		memPath := filepath.Join(userHome, ".claude", "projects", "bulk", "memory", fmt.Sprintf("mem-%03d.md", i))
		mustWriteTestFile(t, memPath, fmt.Sprintf("memory entry %d\n", i))
	}

	preview := PreviewConfigImport(userHome, solirHome, []string{"claude"}, grant)
	memoryCount := 0
	for _, cand := range preview.Candidates {
		if cand.Category == importCategoryMemory {
			memoryCount++
		}
	}
	if memoryCount != maxMemoryImportFiles {
		t.Fatalf("expected memory scan capped at %d, got %d", maxMemoryImportFiles, memoryCount)
	}

	targetID := "import:claude:agents_md:claude-md"
	resp, err := ApplyConfigImport(userHome, solirHome, "", []string{targetID, "import:claude:skill:missing"}, grant)
	if err != nil {
		t.Fatalf("selective apply failed: %v", err)
	}
	if resp.ImportedCount != 1 || resp.SkippedCount != 1 {
		t.Fatalf("expected ImportedCount=1 SkippedCount=1, got %+v", resp)
	}
	if len(resp.Warnings) != 1 || !strings.Contains(resp.Warnings[0], "not found") {
		t.Fatalf("expected missing candidate warning, got %v", resp.Warnings)
	}

	mustWriteTestFile(t, claudeMDPath, "# v2 updated rules\n")
	updatedPreview := PreviewConfigImport(userHome, solirHome, []string{"claude"}, grant)
	for _, cand := range updatedPreview.Candidates {
		if cand.Id == targetID && cand.AlreadyImported {
			t.Fatal("expected modified CLAUDE.md to clear AlreadyImported")
		}
	}
}
