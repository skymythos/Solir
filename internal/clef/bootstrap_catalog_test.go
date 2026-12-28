package clef

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func newCatalogGateway(t *testing.T) *Gateway {
	t.Helper()
	t.Setenv("SOLIR_MAGPIE_MODEL", "")
	g := &Gateway{adapters: adapters.NewRouter(nil), maasRouting: make(map[string]maas.CLIRoutingConfig)}
	t.Cleanup(func() {
		if err := g.adapters.Close(); err != nil {
			t.Error(err)
		}
	})
	return g
}

func codexBootstrapEntry(t *testing.T, entries []*clefpb.CliRuntimeInfo) *clefpb.CliRuntimeInfo {
	t.Helper()
	for _, cli := range entries {
		if cli.Id == "codex" {
			return cli
		}
	}
	t.Fatal("missing Codex entry")
	return nil
}

func TestNativeCodexOfflineBootstrap(t *testing.T) {
	g := newCatalogGateway(t)
	g.maasRouting["codex"] = maas.CLIRoutingConfig{Mode: "maas"}
	path := filepath.Join(t.TempDir(), "codex")
	entry := tools.ToolEntry{ID: "codex", BinaryPath: path, Installed: true}
	var calls []string
	probe := func(ctx context.Context, id, bin string) tools.RuntimeModelCatalog {
		t.Helper()
		if _, bounded := ctx.Deadline(); !bounded || ctx.Err() != nil || id != "codex" {
			t.Fatalf("unexpected catalog request for %q, bounded=%v, err=%v", id, bounded, ctx.Err())
		}
		calls = append(calls, bin)
		if bin != path {
			return tools.CatalogForCLI(id)
		}
		return tools.RuntimeModelCatalog{
			DefaultModel:      "auto",
			Models:            []string{"auto", "codex-local"},
			ModelEffortLevels: map[string][]string{"codex-local": {"ultra"}},
		}
	}
	catalog := func() *clefpb.CliRuntimeInfo {
		t.Helper()
		return codexBootstrapEntry(t, g.bootstrapWithProbe([]tools.ToolEntry{entry}, probe))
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
	if len(calls) != 0 {
		t.Fatal("unexpected probe for routed Codex")
	}
	item := catalog()
	if !slices.Equal(item.Models, []string{"auto", "codex-local"}) || !slices.Equal(item.ModelEffortLevels["codex-local"].GetLevels(), []string{"ultra"}) || len(item.Capabilities.ModelOptions) != 0 {
		t.Fatalf("bad cold-start catalog %v", item)
	}
	if !slices.Equal(calls, []string{path}) {
		t.Fatalf("expected one native lookup, got %v", calls)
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
	if !slices.Equal(calls, []string{path, entry.BinaryPath}) {
		t.Fatalf("routed request leaked to the native probe: %v", calls)
	}
}

func TestCodexBootstrapRechecksRouteBeforePublishing(t *testing.T) {
	g := newCatalogGateway(t)
	entry := tools.ToolEntry{ID: "codex", BinaryPath: filepath.Join(t.TempDir(), "codex"), Installed: true}
	probe := func(context.Context, string, string) tools.RuntimeModelCatalog {
		g.stateMu.Lock()
		defer g.stateMu.Unlock()
		g.maasProviders = map[string]*maas.MaasProvider{"p": {ID: "p", Enabled: true}}
		g.maasRouting["codex"] = maas.CLIRoutingConfig{Mode: "maas", ProviderID: "p"}
		return tools.RuntimeModelCatalog{Models: []string{"local-only"}}
	}
	item := codexBootstrapEntry(t, g.bootstrapWithProbe([]tools.ToolEntry{entry}, probe))
	if item.Mode != "maas" || slices.Contains(item.Models, "local-only") {
		t.Fatalf("published a local catalog after a route change: %v", item)
	}
}

func TestInstalledCodexOfflineBootstrap(t *testing.T) {
	if os.Getenv("SOLIR_CODEX_LOOPBACK_E2E") != "1" {
		t.Skip("set SOLIR_CODEX_LOOPBACK_E2E=1 and SOLIR_CODEX_BIN to read the installed offline catalog")
	}
	path := os.Getenv("SOLIR_CODEX_BIN")
	if !filepath.IsAbs(path) {
		t.Fatal("SOLIR_CODEX_BIN must be an absolute path")
	}
	g := newCatalogGateway(t)
	entry := tools.ToolEntry{ID: "codex", BinaryPath: path, Installed: true}
	item := codexBootstrapEntry(t, g.buildBootstrapCLIs([]tools.ToolEntry{entry}))
	if item.Mode != "native" || item.DefaultModel != "auto" || len(item.Models) < 2 || slices.Equal(item.Models, tools.CatalogForCLI("codex").Models) {
		t.Fatalf("expected a distinct installed offline catalog: %v", item.Models)
	}
	t.Logf("installed offline choices %v", item.Models)
}
