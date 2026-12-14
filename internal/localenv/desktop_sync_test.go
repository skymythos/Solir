package localenv

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func writeLocalTestFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestDesktopMCPAndSkillsDiscoveryAndConfigImport(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()

	writeLocalTestFile(t,
		filepath.Join(userHome, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
		`{"mcpServers":{"claude-fs":{"command":"/usr/bin/env","args":["fs-mcp"]}}}`,
	)
	writeLocalTestFile(t,
		filepath.Join(userHome, ".gemini", "config", "mcp_config.json"),
		`{"mcpServers":{"agy-docs":{"command":"/usr/bin/env","args":["agy-docs"]}}}`,
	)
	writeLocalTestFile(t,
		filepath.Join(userHome, ".gemini", "config", "GEMINI.md"),
		"Use guard clauses and clean interfaces.\n",
	)
	writeLocalTestFile(t,
		filepath.Join(userHome, ".gemini", "config", "skills", "agy-release", "SKILL.md"),
		"---\nname: agy-release\ndescription: Release workflow\n---\n- Run tests\n",
	)
	writeLocalTestFile(t,
		filepath.Join(userHome, ".gemini", "config", "hooks.json"),
		`{"preToolUse":[{"name":"guard-check","command":"echo","args":["ok"]}]}`,
	)
	writeLocalTestFile(t,
		filepath.Join(userHome, ".cursor", "mcp.json"),
		`{"mcpServers":{"cursor-browser":{"command":"cursor-mcp"}}}`,
	)
	writeLocalTestFile(t,
		filepath.Join(userHome, ".config", "zed", "settings.json"),
		`{"context_servers":{"zed-git":{"command":{"path":"zed-git-mcp","args":["--stdio"]}}}}`,
	)

	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := policy.SetDiscovery(true, true); err != nil {
		t.Fatal(err)
	}
	grant, ok := policy.DiscoveryGrant()
	if !ok {
		t.Fatal("expected valid DiscoveryGrant")
	}

	mcps := ScanMCPServers(userHome, grant)
	foundMCP := make(map[string]bool, len(mcps))
	for _, m := range mcps {
		foundMCP[m.Name] = true
	}
	for _, want := range []string{"claude-fs", "agy-docs", "cursor-browser", "zed-git"} {
		if !foundMCP[want] {
			t.Fatalf("expected desktop MCP %q to be discovered, got %+v", want, mcps)
		}
	}

	skills := ScanSkills(userHome, grant)
	if len(skills) != 1 || skills[0].Name != "agy-release" {
		t.Fatalf("expected Antigravity Desktop skill agy-release, got %+v", skills)
	}

	preview := PreviewConfigImport(userHome, solirHome, []string{"claude", "codex", "antigravity", "desktop"}, grant)
	if !preview.GetDiscoveryGranted() {
		t.Fatal("expected discoveryGranted=true")
	}
	bySource := make(map[string]int)
	for _, cand := range preview.GetCandidates() {
		bySource[cand.GetSource()]++
	}
	if bySource["claude"] < 1 || bySource["antigravity"] < 4 || bySource["desktop"] < 2 {
		t.Fatalf("unexpected import candidate distribution by source: %+v (candidates=%d)", bySource, len(preview.GetCandidates()))
	}
}
