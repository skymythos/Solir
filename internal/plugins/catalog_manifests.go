package plugins

func builtinCatalogManifests() []PluginManifest {
	return []PluginManifest{
		{
			ID: "solir.data-explorer", Name: "Data Explorer", Version: "1.0.0", Author: "Solir Core",
			Description: "Inspect JSON and JSON Lines as a tree, or sort and filter CSV and TSV tables. Runs offline on the file you choose.",
			PublisherID: builtinPublisherID, IssuedAt: "2026-12-23T00:00:00Z", Capabilities: []string{"file_viewer"},
			WorkerEntrypoint: builtinWorkerEntrypoint, WorkerSHA256: builtinWorkerSHA256("solir.data-explorer"),
			Viewers: []FileViewer{
				{ID: "tree", Title: "JSON Tree", Extensions: []string{".json", ".jsonl", ".ndjson"}, Format: "json"},
				{ID: "csv", Title: "Data Table", Extensions: []string{".csv"}, Format: "csv"},
				{ID: "tsv", Title: "Data Table", Extensions: []string{".tsv"}, Format: "tsv"},
			},
		},
		{
			ID:               "solir.git-worktree-lens",
			Name:             "Git Worktree Lens",
			Version:          "1.0.0",
			Description:      "Inspects active Git worktrees, branch divergence, and uncommitted patch density inside the workbench.",
			Author:           "Solir Core",
			Capabilities:     []string{"workspace_read", "git_status"},
			WorkerEntrypoint: builtinWorkerEntrypoint,
			WorkerSHA256:     builtinWorkerSHA256("solir.git-worktree-lens"),
			PublisherID:      builtinPublisherID,
			IssuedAt:         "2026-01-01T00:00:00Z",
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
			ID:               "solir.security-posture-card",
			Name:             "Security Posture Card",
			Version:          "1.0.0",
			Description:      "Surfaces trust ledger verifications, sandbox boundary posture, and hybrid signature telemetry.",
			Author:           "Solir Core",
			Capabilities:     []string{"audit_read", "trust_ledger_read"},
			WorkerEntrypoint: builtinWorkerEntrypoint,
			WorkerSHA256:     builtinWorkerSHA256("solir.security-posture-card"),
			PublisherID:      builtinPublisherID,
			IssuedAt:         "2026-01-01T00:00:00Z",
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
			ID:               "solir.benchmark-runner",
			Name:             "Benchmark Runner",
			Version:          "1.0.0",
			Description:      "Runs reproducible workspace microbenchmarks inside the OS-native Solir sandbox.",
			Author:           "Solir Core",
			Capabilities:     []string{"workspace_read", "sandbox_exec"},
			WorkerEntrypoint: builtinWorkerEntrypoint,
			WorkerSHA256:     builtinWorkerSHA256("solir.benchmark-runner"),
			PublisherID:      builtinPublisherID,
			IssuedAt:         "2026-01-01T00:00:00Z",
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
		builtinDingTalkCatalogManifest(),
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
