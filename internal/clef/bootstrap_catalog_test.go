package clef

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func TestNativeCodexOfflineBootstrap(t *testing.T) {
	t.Setenv("SOLIR_MAGPIE_MODEL", "")
	path := filepath.Join(t.TempDir(), "codex")
	if err := os.WriteFile(path, []byte(`#!/bin/sh
printf '.' >> "$0.called"
printf '%s' '{"models":[{"visibility":"list","slug":"codex-local","supported_reasoning_levels":[{"effort":"ultra"}]}]}'
`), 0700); err != nil {
		t.Fatal(err)
	}
	g := &Gateway{adapters: adapters.NewRouter(nil), maasRouting: map[string]maas.CLIRoutingConfig{"codex": {Mode: "maas"}}}
	t.Cleanup(func() {
		if err := g.adapters.Close(); err != nil {
			t.Error(err)
		}
	})
	entry := tools.ToolEntry{ID: "codex", BinaryPath: path, Installed: true}
	catalog := func() *clefpb.CliRuntimeInfo {
		t.Helper()
		for _, cli := range g.buildBootstrapCLIs([]tools.ToolEntry{entry}) {
			if cli.Id == "codex" {
				return cli
			}
		}
		t.Fatal("missing Codex entry")
		return nil
	}
	if slices.Contains(catalog().Models, "codex-local") {
		t.Fatal("local catalog crossed a provider route")
	}
	delete(g.maasRouting, "codex")
	t.Setenv("SOLIR_MAGPIE_MODEL", "codex/fixed")
	if !slices.Equal(catalog().Models, []string{"codex/fixed"}) {
		t.Fatal("lost fixed route")
	}
	t.Setenv("SOLIR_MAGPIE_MODEL", "")
	if _, err := os.Stat(path + ".called"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("unexpected probe for routed Codex")
	}
	item := catalog()
	if !slices.Equal(item.Models, []string{"auto", "codex-local"}) || !slices.Equal(item.ModelEffortLevels["codex-local"].GetLevels(), []string{"ultra"}) || len(item.Capabilities.ModelOptions) != 0 {
		t.Fatalf("bad cold-start catalog %v", item)
	}
	entry.BinaryPath = filepath.Join(t.TempDir(), "missing")
	fallback := catalog()
	if fallback.DefaultModel != "auto" || fallback.DefaultEffort != "" || len(fallback.ModelEffortLevels["auto"].GetLevels()) != 0 || len(fallback.ModelEffortLevels["gpt-5.4"].GetLevels()) == 0 {
		t.Fatalf("fallback invented automatic effort or lost explicit model levels: %v", fallback)
	}
	g.maasProviders = map[string]*maas.MaasProvider{"provider": {ID: "provider", Enabled: true}}
	g.maasRouting["codex"] = maas.CLIRoutingConfig{Mode: "maas", ProviderID: "provider"}
	routed := catalog()
	if routed.Mode != "maas" || routed.DefaultEffort != tools.CatalogForCLI("codex").DefaultEffort {
		t.Fatalf("native fallback modified a provider route: %v", routed)
	}
}
