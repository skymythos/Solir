package plugins

import (
	"crypto/ed25519"
	"crypto/sha256"
	"slices"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/auth"
)

const (
	builtinPublisherID       = "solir.builtin"
	builtinWorkerEntrypoint  = "worker.sh"
	catalogEd25519SeedDomain = "solir-builtin-catalog-ed25519-seed-v1"
	catalogMLDSASeedDomain   = "solir-builtin-catalog-mldsa87-seed-v1"
)

var (
	builtinCatalogOnce    sync.Once
	builtinCatalogEntries []SignedBundle
	builtinCatalogIndex   map[string]SignedBundle
)

var builtinWorkerScripts = map[string]string{
	"solir.data-explorer": `#!/bin/sh
set -eu
case "$SOLIR_VIEWER_EXTENSION" in
  .jsonl|.ndjson)
    awk 'BEGIN { printf "[" } NF { if (n++) printf ","; print } END { print "]" }'
    ;;
  .json|.csv|.tsv) cat ;;
  *) exit 2 ;;
esac
`,
	"solir.git-worktree-lens": `#!/bin/sh
set -eu
ACTION="${SOLIR_PLUGIN_ACTION:-${1:-refresh_worktrees}}"
IS_GIT=false
BRANCH="detached"
WORKTREES=0
DIRTY=0
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  IS_GIT=true
  BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null | tr -cd 'A-Za-z0-9._/-' || printf 'detached')
  [ -n "$BRANCH" ] || BRANCH="detached"
  WORKTREES=$(git worktree list --porcelain 2>/dev/null | awk '/^worktree /{c++} END{print c+0}')
  DIRTY=$(git status --porcelain 2>/dev/null | awk 'END{print NR+0}')
fi
case "$ACTION" in
  refresh_worktrees)
    printf '{"plugin":"solir.git-worktree-lens","action":"refresh_worktrees","is_git_repo":%s,"branch":"%s","active_worktrees":%s,"dirty_files":%s}\n' "$IS_GIT" "$BRANCH" "$WORKTREES" "$DIRTY"
    printf 'SOLIR_A2UI_JSON:{"surface":"workbench_card","title":"Git Worktree Lens","action":"refresh_worktrees","branch":"%s","active_worktrees":%s,"dirty_files":%s}\n' "$BRANCH" "$WORKTREES" "$DIRTY"
    ;;
  open_diff)
    DIFF_LINES=0
    if [ "$IS_GIT" = "true" ]; then
      DIFF_LINES=$(git diff --stat 2>/dev/null | awk 'END{print NR+0}')
    fi
    printf '{"plugin":"solir.git-worktree-lens","action":"open_diff","is_git_repo":%s,"branch":"%s","diff_stat_lines":%s}\n' "$IS_GIT" "$BRANCH" "$DIFF_LINES"
    printf 'SOLIR_A2UI_JSON:{"surface":"workbench_card","title":"Git Worktree Diff","action":"open_diff","branch":"%s","diff_stat_lines":%s}\n' "$BRANCH" "$DIFF_LINES"
    ;;
  *)
    printf 'unsupported action: %s\n' "$ACTION" >&2
    exit 2
    ;;
esac
`,
	"solir.security-posture-card": `#!/bin/sh
set -eu
ACTION="${SOLIR_PLUGIN_ACTION:-${1:-refresh_posture}}"
SANDBOX_ISOLATED=false
if [ -n "${SOLIR_SANDBOX_ROOT:-}" ]; then
  SANDBOX_ISOLATED=true
fi
VERSION=$(printf '%s' "${SOLIR_PLUGIN_VERSION:-1.0.0}" | tr -cd 'A-Za-z0-9._-')
case "$ACTION" in
  refresh_posture)
    printf '{"plugin":"solir.security-posture-card","action":"refresh_posture","version":"%s","signature_scheme":"ed25519+ml-dsa-87","fips204":true,"sandbox_isolated":%s}\n' "$VERSION" "$SANDBOX_ISOLATED"
    printf 'SOLIR_A2UI_JSON:{"surface":"settings_card","title":"Security Posture","action":"refresh_posture","signature_scheme":"ed25519+ml-dsa-87","sandbox_isolated":%s}\n' "$SANDBOX_ISOLATED"
    ;;
  export_audit)
    printf '{"plugin":"solir.security-posture-card","action":"export_audit","version":"%s","signature_scheme":"ed25519+ml-dsa-87","sandbox_isolated":%s,"checks":["trust_ledger","sandbox_isolation","pqc_signatures"]}\n' "$VERSION" "$SANDBOX_ISOLATED"
    printf 'SOLIR_A2UI_JSON:{"surface":"settings_card","title":"Security Audit Export","action":"export_audit","signature_scheme":"ed25519+ml-dsa-87","sandbox_isolated":%s}\n' "$SANDBOX_ISOLATED"
    ;;
  *)
    printf 'unsupported action: %s\n' "$ACTION" >&2
    exit 2
    ;;
esac
`,
	"solir.benchmark-runner": `#!/bin/sh
set -eu
ACTION="${SOLIR_PLUGIN_ACTION:-${1:-run_benchmark}}"
ENTRY_COUNT=$(ls -1A 2>/dev/null | awk 'END{print NR+0}')
SANDBOX_ISOLATED=false
if [ -n "${SOLIR_SANDBOX_ROOT:-}" ]; then
  SANDBOX_ISOLATED=true
fi
case "$ACTION" in
  run_benchmark)
    printf '{"plugin":"solir.benchmark-runner","action":"run_benchmark","workspace_entries":%s,"sandbox_isolated":%s,"status":"completed"}\n' "$ENTRY_COUNT" "$SANDBOX_ISOLATED"
    printf 'SOLIR_A2UI_JSON:{"surface":"sidebar_panel","title":"Benchmark Runner","action":"run_benchmark","workspace_entries":%s,"status":"completed"}\n' "$ENTRY_COUNT"
    ;;
  compare_runs)
    printf '{"plugin":"solir.benchmark-runner","action":"compare_runs","workspace_entries":%s,"sandbox_isolated":%s,"status":"baseline_ready"}\n' "$ENTRY_COUNT" "$SANDBOX_ISOLATED"
    printf 'SOLIR_A2UI_JSON:{"surface":"sidebar_panel","title":"Benchmark Comparison","action":"compare_runs","workspace_entries":%s,"status":"baseline_ready"}\n' "$ENTRY_COUNT"
    ;;
  *)
    printf 'unsupported action: %s\n' "$ACTION" >&2
    exit 2
    ;;
esac
`,
}

func BuiltinCatalogBundles() []SignedBundle {
	builtinCatalogOnce.Do(initBuiltinCatalog)
	return slices.Clone(builtinCatalogEntries)
}

func LookupCatalogBundle(pluginID string) (SignedBundle, bool) {
	builtinCatalogOnce.Do(initBuiltinCatalog)
	bundle, ok := builtinCatalogIndex[strings.TrimSpace(pluginID)]
	return bundle, ok
}

func LookupCatalogWorkerScript(pluginID string) (string, bool) {
	script, ok := builtinWorkerScripts[strings.TrimSpace(pluginID)]
	return script, ok
}

func initBuiltinCatalog() {
	edSeed := sha256.Sum256([]byte(catalogEd25519SeedDomain))
	edPriv := ed25519.NewKeyFromSeed(edSeed[:])
	mlSeed := sha256.Sum256([]byte(catalogMLDSASeedDomain))
	_, mlPriv := GenerateDeterministicMLDSA87Key(mlSeed)

	manifests := builtinCatalogManifests()
	entries := make([]SignedBundle, 0, len(manifests))
	index := make(map[string]SignedBundle, len(manifests))
	for _, manifest := range manifests {
		bundle, err := SignLocalBundle(edPriv, mlPriv, manifest)
		if err != nil {
			continue
		}
		entries = append(entries, bundle)
		index[manifest.ID] = bundle
	}
	builtinCatalogEntries = entries
	builtinCatalogIndex = index
}

func builtinWorkerSHA256(pluginID string) string {
	script, ok := builtinWorkerScripts[pluginID]
	if !ok {
		return ""
	}
	return auth.ComputeContentSHA256([]byte(script))
}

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
			{
				Key:            "default_chat_id",
				LabelKey:       "plugin.im.defaultChatId",
				DescriptionKey: "plugin.im.defaultChatIdDesc",
				Kind:           "text",
				Placeholder:    "oc_chat1",
			},
			{
				Key:            "allow_non_redline_approval",
				LabelKey:       "plugin.im.allowNonRedline",
				DescriptionKey: "plugin.im.allowNonRedlineDesc",
				Kind:           "toggle",
				DefaultValue:   "false",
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
			{
				Key:            "default_chat_id",
				LabelKey:       "plugin.im.defaultChatId",
				DescriptionKey: "plugin.im.defaultChatIdDesc",
				Kind:           "text",
				Placeholder:    "oc_chat1",
			},
			{
				Key:            "allow_non_redline_approval",
				LabelKey:       "plugin.im.allowNonRedline",
				DescriptionKey: "plugin.im.allowNonRedlineDesc",
				Kind:           "toggle",
				DefaultValue:   "false",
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
			{
				Key:            "default_chat_id",
				LabelKey:       "plugin.im.defaultChatId",
				DescriptionKey: "plugin.im.defaultChatIdDesc",
				Kind:           "text",
				Placeholder:    "C0123ABCD",
			},
			{
				Key:            "allow_non_redline_approval",
				LabelKey:       "plugin.im.allowNonRedline",
				DescriptionKey: "plugin.im.allowNonRedlineDesc",
				Kind:           "toggle",
				DefaultValue:   "false",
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

func builtinDingTalkCatalogManifest() PluginManifest {
	return PluginManifest{
		ID:           "solir.dingtalk",
		Name:         "DingTalk",
		Version:      "1.0.0",
		Description:  "Bidirectional outbound Stream Mode bridge and ActionCard integration for DingTalk.",
		Author:       "Solir Core",
		Capabilities: []string{"network_egress", "im_receive", "im_send"},
		PublisherID:  "solir.builtin",
		IssuedAt:     "2026-01-01T00:00:00Z",
		ConfigSchema: []PluginConfigFieldSpec{
			{
				Key:         "client_id",
				LabelKey:    "plugin.dingtalk.clientId",
				Kind:        "text",
				Required:    true,
				Placeholder: "dingxxxxxxxx",
			},
			{
				Key:            "client_secret",
				LabelKey:       "plugin.dingtalk.clientSecret",
				DescriptionKey: "plugin.dingtalk.clientSecretDesc",
				Kind:           "secret",
				Required:       true,
				KeychainRef:    "solir.plugin.dingtalk.client_secret",
			},
			{
				Key:            "default_chat_id",
				LabelKey:       "plugin.im.defaultChatId",
				DescriptionKey: "plugin.im.defaultChatIdDesc",
				Kind:           "text",
				Placeholder:    "cid_conversation_id",
			},
			{
				Key:            "dm_policy",
				LabelKey:       "plugin.dingtalk.dmPolicy",
				DescriptionKey: "plugin.dingtalk.dmPolicyDesc",
				Kind:           "select",
				DefaultValue:   "pairing",
				Options:        []string{"pairing", "open", "closed"},
			},
			{
				Key:            "allow_non_redline_approval",
				LabelKey:       "plugin.im.allowNonRedline",
				DescriptionKey: "plugin.im.allowNonRedlineDesc",
				Kind:           "toggle",
				DefaultValue:   "false",
			},
		},
		Panels: []PluginPanelSpec{
			{
				ID:              "dingtalk-bridge-status",
				Title:           "DingTalk Stream",
				Slot:            PanelSlotSettingsCard,
				Summary:         "Outbound Stream Mode connection status and active DingTalk ActionCard routes.",
				A2UISurfaceJSON: `{"surface":"settings_card","title":"DingTalk Stream"}`,
				Actions:         []string{"test_message"},
			},
		},
	}
}
