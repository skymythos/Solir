package plugins

import (
	"crypto/ed25519"
	"crypto/sha256"
	"slices"
	"strings"
	"sync"
)

const (
	catalogEd25519SeedDomain = "solir-builtin-catalog-ed25519-seed-v1"
	catalogMLDSAPubDomain    = "solir-builtin-catalog-mldsa87-pub-v1|"
)

var (
	builtinCatalogOnce    sync.Once
	builtinCatalogEntries []SignedBundle
	builtinCatalogIndex   map[string]SignedBundle
)

func BuiltinCatalogBundles() []SignedBundle {
	builtinCatalogOnce.Do(initBuiltinCatalog)
	return slices.Clone(builtinCatalogEntries)
}

func LookupCatalogBundle(pluginID string) (SignedBundle, bool) {
	builtinCatalogOnce.Do(initBuiltinCatalog)
	bundle, ok := builtinCatalogIndex[strings.TrimSpace(pluginID)]
	return bundle, ok
}

func initBuiltinCatalog() {
	edSeed := sha256.Sum256([]byte(catalogEd25519SeedDomain))
	edPriv := ed25519.NewKeyFromSeed(edSeed[:])
	mlSeed := sha256.Sum256([]byte(catalogMLDSAPubDomain))
	mlPub := expandSHA512Blocks(catalogMLDSAPubDomain, mlSeed[:], MLDSA87PubKeyBytes)

	manifests := builtinCatalogManifests()
	entries := make([]SignedBundle, 0, len(manifests))
	index := make(map[string]SignedBundle, len(manifests))
	for _, manifest := range manifests {
		bundle, err := SignLocalBundle(edPriv, mlPub, manifest)
		if err != nil {
			continue
		}
		entries = append(entries, bundle)
		index[manifest.ID] = bundle
	}
	builtinCatalogEntries = entries
	builtinCatalogIndex = index
}

func builtinCatalogManifests() []PluginManifest {
	return []PluginManifest{
		{
			ID:           "solir.git-worktree-lens",
			Name:         "Git Worktree Lens",
			Version:      "1.0.0",
			Description:  "Inspects active Git worktrees, branch divergence, and uncommitted patch density inside the workbench.",
			Author:       "Solir Core",
			Capabilities: []string{"workspace_read", "git_status"},
			PublisherID:  "solir.builtin",
			IssuedAt:     "2026-01-01T00:00:00Z",
			Panels: []PluginPanelSpec{
				{
					ID:              "worktree-lens-overview",
					Title:           "Worktree Lens",
					Slot:            PanelSlotWorkbenchTab,
					Summary:         "Live Git worktree topology and branch status summary.",
					A2UISurfaceJSON: `{"surface":"workbench_card","title":"Git Worktree Lens","metrics":["active_worktrees","dirty_files","ahead_behind"]}`,
					Actions:         []string{"refresh_worktrees", "open_diff"},
				},
			},
		},
		{
			ID:           "solir.security-posture-card",
			Name:         "Security Posture Card",
			Version:      "1.0.0",
			Description:  "Surfaces trust ledger verifications, sandbox boundary posture, and hybrid signature telemetry.",
			Author:       "Solir Core",
			Capabilities: []string{"audit_read", "trust_ledger_read"},
			PublisherID:  "solir.builtin",
			IssuedAt:     "2026-01-01T00:00:00Z",
			Panels: []PluginPanelSpec{
				{
					ID:              "security-posture-summary",
					Title:           "Security Posture",
					Slot:            PanelSlotSettingsCard,
					Summary:         "Read-only snapshot of TrustLedger entries and sandbox invariants.",
					A2UISurfaceJSON: `{"surface":"settings_card","title":"Security Posture","checks":["trust_ledger","sandbox_isolation","pqc_signatures"]}`,
					Actions:         []string{"refresh_posture", "export_audit"},
				},
			},
		},
		{
			ID:           "solir.benchmark-runner",
			Name:         "Benchmark Runner",
			Version:      "1.0.0",
			Description:  "Runs reproducible workspace microbenchmarks inside the OS-native Solir sandbox.",
			Author:       "Solir Core",
			Capabilities: []string{"workspace_read", "sandbox_exec"},
			PublisherID:  "solir.builtin",
			IssuedAt:     "2026-01-01T00:00:00Z",
			Panels: []PluginPanelSpec{
				{
					ID:              "benchmark-runner-sidebar",
					Title:           "Benchmarks",
					Slot:            PanelSlotSidebarTab,
					Summary:         "Quick-launch sandboxed benchmarks and compare latency regressions.",
					A2UISurfaceJSON: `{"surface":"sidebar_panel","title":"Benchmark Runner","views":["recent_runs","compare_baseline"]}`,
					Actions:         []string{"run_benchmark", "compare_runs"},
				},
			},
		},
	}
}
