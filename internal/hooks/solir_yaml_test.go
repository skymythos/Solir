package hooks

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestParseSolirYAMLFullSectionsAlongsideHooks(t *testing.T) {
	dir := t.TempDir()
	yamlDoc := `
version: 1
setup:
  - pnpm install --frozen-lockfile
  - name: fetch-assets
    command: curl -fsSL https://example.com/data.json -o data.json
archive:
  - rm -rf .cache/build
scripts:
  dev: pnpm dev --port 5173
  "build:web": "pnpm --filter web build"
ports:
  - 3000
  - 5173
  - 3000
defaults:
  cli: claude
  model: claude-sonnet-4-6
  profile: work-account
hooks:
  - id: pre-check
    event: preToolUse
    command: /bin/echo
    args: ["ok"]
`
	cfgPath := filepath.Join(dir, "solir.yaml")
	if err := os.WriteFile(cfgPath, []byte(yamlDoc), 0o600); err != nil {
		t.Fatal(err)
	}

	cfg, err := LoadProjectConfig(dir)
	if err != nil {
		t.Fatalf("LoadProjectConfig: %v", err)
	}
	if !cfg.Found || cfg.ConfigPath != cfgPath {
		t.Fatalf("expected Found=true path=%q, got %+v", cfgPath, cfg)
	}
	if len(cfg.SetupScripts) != 2 {
		t.Fatalf("expected 2 setup scripts, got %+v", cfg.SetupScripts)
	}
	if cfg.SetupScripts[0].Name != "setup-1" || cfg.SetupScripts[0].Command != "pnpm install --frozen-lockfile" {
		t.Fatalf("unexpected setup[0]: %+v", cfg.SetupScripts[0])
	}
	if cfg.SetupScripts[1].Name != "fetch-assets" || cfg.SetupScripts[1].Command != "curl -fsSL https://example.com/data.json -o data.json" {
		t.Fatalf("unexpected setup[1]: %+v", cfg.SetupScripts[1])
	}
	wantSum := sha256.Sum256([]byte("setup\nfetch-assets\ncurl -fsSL https://example.com/data.json -o data.json"))
	if cfg.SetupScripts[1].ContentSHA256 != hex.EncodeToString(wantSum[:]) {
		t.Fatalf("unexpected ContentSHA256: got %q want %q", cfg.SetupScripts[1].ContentSHA256, hex.EncodeToString(wantSum[:]))
	}
	if len(cfg.ArchiveScripts) != 1 || cfg.ArchiveScripts[0].Name != "archive-1" || cfg.ArchiveScripts[0].Phase != "archive" {
		t.Fatalf("unexpected archive scripts: %+v", cfg.ArchiveScripts)
	}
	if len(cfg.NamedScripts) != 2 || cfg.NamedScripts[0].Name != "dev" || cfg.NamedScripts[1].Name != "build:web" {
		t.Fatalf("unexpected named scripts: %+v", cfg.NamedScripts)
	}
	if !slices.Equal(cfg.DeclaredPorts, []int{3000, 5173}) {
		t.Fatalf("unexpected declared ports: %v", cfg.DeclaredPorts)
	}
	if cfg.Defaults.CLI != "claude" || cfg.Defaults.Model != "claude-sonnet-4-6" || cfg.Defaults.Profile != "work-account" {
		t.Fatalf("unexpected defaults: %+v", cfg.Defaults)
	}

	found, ok := cfg.FindScript("scripts", "dev")
	if !ok || found.Command != "pnpm dev --port 5173" {
		t.Fatalf("expected FindScript(scripts, dev), got (%+v, %v)", found, ok)
	}
	foundAlias, ok := cfg.FindScript("named", "build:web")
	if !ok || foundAlias.Command != "pnpm --filter web build" {
		t.Fatalf("expected FindScript(named, build:web), got (%+v, %v)", foundAlias, ok)
	}

	hookDefs, hookPath, err := LoadProjectHooks("proj-1", dir)
	if err != nil {
		t.Fatalf("LoadProjectHooks alongside sections: %v", err)
	}
	if hookPath != cfgPath || len(hookDefs) != 1 || hookDefs[0].ID != "pre-check" {
		t.Fatalf("unexpected hooks alongside sections: path=%q defs=%+v", hookPath, hookDefs)
	}
}

func TestLoadProjectConfigYmlFlowSyntaxAndErrors(t *testing.T) {
	emptyDir := t.TempDir()
	missing, err := LoadProjectConfig(emptyDir)
	if err != nil {
		t.Fatalf("LoadProjectConfig missing: %v", err)
	}
	if missing.Found {
		t.Fatalf("expected Found=false for missing solir.yaml")
	}

	ymlDir := t.TempDir()
	ymlDoc := "setup: [\"echo one\", \"echo two\"]\narchive: echo bye\nports: [8080, 9090]\n"
	if err := os.WriteFile(filepath.Join(ymlDir, "solir.yml"), []byte(ymlDoc), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadProjectConfig(ymlDir)
	if err != nil {
		t.Fatalf("LoadProjectConfig solir.yml: %v", err)
	}
	if !cfg.Found || len(cfg.SetupScripts) != 2 || len(cfg.ArchiveScripts) != 1 || !slices.Equal(cfg.DeclaredPorts, []int{8080, 9090}) {
		t.Fatalf("unexpected solir.yml parse result: %+v", cfg)
	}

	if _, err := ParseProjectConfigBytes([]byte("ports:\n  - 70000\n"), "solir.yaml"); err == nil {
		t.Fatalf("expected error for out-of-range port")
	}
}
