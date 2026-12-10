package localenv

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestResolveCLIPathFindsUserBinAndRejectsUnknownID(t *testing.T) {
	home := t.TempDir()
	binDir := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	fakeCodex := filepath.Join(binDir, "codex")
	if err := os.WriteFile(fakeCodex, []byte("#!/bin/sh\necho ok\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", "")
	if got := ResolveCLIPath(home, "codex"); got != fakeCodex {
		t.Fatalf("expected %q, got %q", fakeCodex, got)
	}
	if got := ResolveCLIPath(home, "unknown-cli"); got != "" {
		t.Fatalf("expected empty path for unknown CLI, got %q", got)
	}
}

func TestScanSkillsAndMCPServersRequireValidDiscoveryGrant(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()

	skillDir := filepath.Join(userHome, ".agents", "skills", "demo-skill")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte("---\nname: demo-skill\ndescription: Demo skill\n---\n- Verify output\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userHome, ".claude.json"), []byte(`{"mcpServers":{"demo-mcp":{"command":"demo"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}

	var emptyGrant sandbox.DiscoveryGrant
	if got := ScanSkills(userHome, emptyGrant); len(got) != 0 {
		t.Fatalf("expected empty DiscoveryGrant to return 0 skills, got %+v", got)
	}
	if got := ScanMCPServers(userHome, emptyGrant); len(got) != 0 {
		t.Fatalf("expected empty DiscoveryGrant to return 0 MCPs, got %+v", got)
	}

	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := policy.DiscoveryGrant(); ok {
		t.Fatal("expected DiscoveryGrant to fail closed by default")
	}
	if _, err := policy.SetDiscovery(true, true); err != nil {
		t.Fatal(err)
	}
	grant, ok := policy.DiscoveryGrant()
	if !ok {
		t.Fatal("expected valid DiscoveryGrant after opt-in")
	}
	skills := ScanSkills(userHome, grant)
	if len(skills) != 1 || skills[0].Name != "demo-skill" {
		t.Fatalf("expected 1 discovered skill, got %+v", skills)
	}
	mcps := ScanMCPServers(userHome, grant)
	if len(mcps) != 1 || mcps[0].Name != "demo-mcp" {
		t.Fatalf("expected 1 discovered MCP server, got %+v", mcps)
	}
}
