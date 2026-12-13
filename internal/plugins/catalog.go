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
		builtinGitHubCatalogManifest(),
		builtinFeishuCatalogManifest(),
		builtinLarkCatalogManifest(),
		builtinSlackCatalogManifest(),
	}
}

func builtinGitHubCatalogManifest() PluginManifest {
	return PluginManifest{
		ID:           "solir.github",
		Name:         "GitHub / GHE",
		Version:      "1.0.0",
		Description:  "Connects GitHub and GitHub Enterprise for PR/Issue tools, CI/Review tracking, and merged-branch sync across all CLIs.",
		Author:       "Solir Core",
		Capabilities: []string{"network_egress", "github_pr_read", "github_pr_write"},
		PublisherID:  "solir.builtin",
		IssuedAt:     "2026-01-01T00:00:00Z",
		ConfigSchema: []PluginConfigFieldSpec{
			{
				Key:            "default_host",
				LabelKey:       "plugin.github.host",
				DescriptionKey: "plugin.github.hostDesc",
				Kind:           "text",
				DefaultValue:   "github.com",
				Placeholder:    "github.com",
			},
			{
				Key:            "pat",
				LabelKey:       "plugin.github.pat",
				DescriptionKey: "plugin.github.patDesc",
				Kind:           "secret",
				KeychainRef:    "solir.plugin.github.pat",
				Placeholder:    "ghp_...",
			},
			{
				Key:            "pr_watch_mode",
				LabelKey:       "plugin.github.watchMode",
				DescriptionKey: "plugin.github.watchModeDesc",
				Kind:           "select",
				DefaultValue:   "notify_and_draft",
				Options:        []string{"notify_and_draft", "auto_fix", "off"},
			},
			{
				Key:            "auto_sync_merged",
				LabelKey:       "plugin.github.autoSyncMerged",
				DescriptionKey: "plugin.github.autoSyncMergedDesc",
				Kind:           "toggle",
				DefaultValue:   "true",
			},
			{
				Key:          "poll_interval_sec",
				LabelKey:     "plugin.github.pollInterval",
				Kind:         "text",
				DefaultValue: "90",
				Placeholder:  "90",
			},
		},
		Panels: []PluginPanelSpec{
			{
				ID:              "github-pr-watch",
				Title:           "GitHub PR Watch",
				Slot:            PanelSlotWorkbenchTab,
				Summary:         "Tracks bound PR CI checks, review threads, merge conflicts, and local branch sync.",
				A2UISurfaceJSON: `{"surface":"workbench_card","title":"GitHub PR Watch"}`,
				Actions:         []string{"poll_now", "sync_merged"},
			},
		},
	}
}

func builtinFeishuCatalogManifest() PluginManifest {
	return PluginManifest{
		ID:           "solir.feishu",
		Name:         "Feishu (Lark CN)",
		Version:      "1.0.0",
		Description:  "Bidirectional outbound WebSocket bridge and CardKit 2.0 integration for Feishu (open.feishu.cn).",
		Author:       "Solir Core",
		Capabilities: []string{"network_egress", "im_receive", "im_send"},
		PublisherID:  "solir.builtin",
		IssuedAt:     "2026-01-01T00:00:00Z",
		ConfigSchema: []PluginConfigFieldSpec{
			{
				Key:         "app_id",
				LabelKey:    "plugin.feishu.appId",
				Kind:        "text",
				Required:    true,
				Placeholder: "cli_a1b2c3d4",
			},
			{
				Key:            "app_secret",
				LabelKey:       "plugin.feishu.appSecret",
				DescriptionKey: "plugin.feishu.appSecretDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir.plugin.feishu.app_secret",
			},
			{
				Key:            "dm_policy",
				LabelKey:       "plugin.feishu.dmPolicy",
				DescriptionKey: "plugin.feishu.dmPolicyDesc",
				Kind:           "select",
				DefaultValue:   "pairing",
				Options:        []string{"pairing", "open", "closed"},
			},
			{
				Key:            "allow_chat_ids",
				LabelKey:       "plugin.feishu.allowChats",
				DescriptionKey: "plugin.feishu.allowChatsDesc",
				Kind:           "text",
				Placeholder:    "oc_chat1,oc_chat2",
			},
		},
		Panels: []PluginPanelSpec{
			{
				ID:              "feishu-bridge-status",
				Title:           "Feishu Bridge",
				Slot:            PanelSlotSettingsCard,
				Summary:         "Outbound WSS long-connection status and active Feishu return routes.",
				A2UISurfaceJSON: `{"surface":"settings_card","title":"Feishu Bridge"}`,
				Actions:         []string{"test_message"},
			},
		},
	}
}

func builtinLarkCatalogManifest() PluginManifest {
	return PluginManifest{
		ID:           "solir.lark",
		Name:         "Lark (Global)",
		Version:      "1.0.0",
		Description:  "Bidirectional outbound WebSocket bridge and CardKit 2.0 integration for Lark International (open.larksuite.com).",
		Author:       "Solir Core",
		Capabilities: []string{"network_egress", "im_receive", "im_send"},
		PublisherID:  "solir.builtin",
		IssuedAt:     "2026-01-01T00:00:00Z",
		ConfigSchema: []PluginConfigFieldSpec{
			{
				Key:         "app_id",
				LabelKey:    "plugin.lark.appId",
				Kind:        "text",
				Required:    true,
				Placeholder: "cli_global123",
			},
			{
				Key:            "app_secret",
				LabelKey:       "plugin.lark.appSecret",
				DescriptionKey: "plugin.lark.appSecretDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir.plugin.lark.app_secret",
			},
			{
				Key:            "dm_policy",
				LabelKey:       "plugin.lark.dmPolicy",
				DescriptionKey: "plugin.lark.dmPolicyDesc",
				Kind:           "select",
				DefaultValue:   "pairing",
				Options:        []string{"pairing", "open", "closed"},
			},
			{
				Key:            "allow_chat_ids",
				LabelKey:       "plugin.lark.allowChats",
				DescriptionKey: "plugin.lark.allowChatsDesc",
				Kind:           "text",
				Placeholder:    "oc_chat1,oc_chat2",
			},
		},
		Panels: []PluginPanelSpec{
			{
				ID:              "lark-bridge-status",
				Title:           "Lark Bridge",
				Slot:            PanelSlotSettingsCard,
				Summary:         "Outbound WSS long-connection status and active Lark return routes.",
				A2UISurfaceJSON: `{"surface":"settings_card","title":"Lark Bridge"}`,
				Actions:         []string{"test_message"},
			},
		},
	}
}

func builtinSlackCatalogManifest() PluginManifest {
	return PluginManifest{
		ID:           "solir.slack",
		Name:         "Slack",
		Version:      "1.0.0",
		Description:  "Bidirectional outbound Socket Mode bridge, Block Kit cards, and channel/thread tools for Slack.",
		Author:       "Solir Core",
		Capabilities: []string{"network_egress", "im_receive", "im_send"},
		PublisherID:  "solir.builtin",
		IssuedAt:     "2026-01-01T00:00:00Z",
		ConfigSchema: []PluginConfigFieldSpec{
			{
				Key:            "bot_token",
				LabelKey:       "plugin.slack.botToken",
				DescriptionKey: "plugin.slack.botTokenDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir.plugin.slack.bot_token",
				Placeholder:    "xoxb-...",
			},
			{
				Key:            "app_token",
				LabelKey:       "plugin.slack.appToken",
				DescriptionKey: "plugin.slack.appTokenDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir.plugin.slack.app_token",
				Placeholder:    "xapp-...",
			},
			{
				Key:            "dm_policy",
				LabelKey:       "plugin.slack.dmPolicy",
				DescriptionKey: "plugin.slack.dmPolicyDesc",
				Kind:           "select",
				DefaultValue:   "pairing",
				Options:        []string{"pairing", "open", "closed"},
			},
			{
				Key:            "allow_channel_ids",
				LabelKey:       "plugin.slack.allowChannels",
				DescriptionKey: "plugin.slack.allowChannelsDesc",
				Kind:           "text",
				Placeholder:    "C0123ABCD,D0456EFGH",
			},
		},
		Panels: []PluginPanelSpec{
			{
				ID:              "slack-bridge-status",
				Title:           "Slack Socket Mode",
				Slot:            PanelSlotSettingsCard,
				Summary:         "Outbound Socket Mode connection status and bound Slack threads.",
				A2UISurfaceJSON: `{"surface":"settings_card","title":"Slack Socket Mode"}`,
				Actions:         []string{"test_message"},
			},
		},
	}
}
