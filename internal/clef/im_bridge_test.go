package clef

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func newPluginIMTestGateway(t *testing.T, solirHome, userHome string) *Gateway {
	t.Helper()
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Trust:     trust,
		Bus:       bus.NewEventBus(64),
		Sessions:  sessions,
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	return gw
}

func installBuiltinPluginForTest(t *testing.T, gw *Gateway, pluginID string, cfg map[string]string) {
	t.Helper()
	entry := findPluginEntryByID(gw.pluginsReg.List(), pluginID)
	if entry == nil {
		t.Fatalf("missing catalog plugin %s", pluginID)
	}
	if !entry.GetInstalled() {
		if _, err := gw.pluginsReg.Install(&clefpb.PluginInstallRequest{
			PluginId:           pluginID,
			ConsentFingerprint: entry.GetPermissionFingerprint(),
		}); err != nil {
			t.Fatalf("install %s: %v", pluginID, err)
		}
	}
	if len(cfg) > 0 {
		if _, err := gw.pluginsReg.Configure(pluginID, cfg); err != nil {
			t.Fatalf("configure %s: %v", pluginID, err)
		}
	}
	gw.pluginMgr.OnPluginLifecycleChanged(pluginID)
}

func TestPluginIMApprovalINV09RedlineAndNonRedlinePolicy(t *testing.T) {
	gw := newPluginIMTestGateway(t, t.TempDir(), t.TempDir())
	defer func() { _ = gw.Close() }()

	installBuiltinPluginForTest(t, gw, "solir.dingtalk", map[string]string{
		"client_id":                  "ding-test-1",
		"default_chat_id":            "cid-ops",
		"allow_non_redline_approval": "false",
	})

	lowRec := &clefpb.ApprovalRecord{
		ApprovalId:  "ap-low-1",
		ProjectId:   "proj-1",
		SessionId:   "sess-1",
		Kind:        clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:   clefpb.RiskLevel_RISK_LEVEL_LOW,
		Action:      "run_tests",
		ImpactScope: "go test ./internal/plugins/...",
		Status:      clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING,
		Title:       "go test",
	}
	gw.recordApproval(lowRec)

	err := gw.handlePluginIMCardAction(context.Background(), plugins.IMCardActionEvent{
		PluginID: "solir.dingtalk",
		ChatID:   "cid-ops",
		TargetID: "ap-low-1",
		Decision: "approved",
		Actor:    "Alice",
	})
	if err == nil || !strings.Contains(err.Error(), "disallows non-redline") {
		t.Fatalf("expected disallow error when toggle is off, got: %v", err)
	}

	if _, err := gw.pluginsReg.Configure("solir.dingtalk", map[string]string{
		"client_id":                  "ding-test-1",
		"default_chat_id":            "cid-ops",
		"allow_non_redline_approval": "true",
	}); err != nil {
		t.Fatal(err)
	}

	if err := gw.handlePluginIMCardAction(t.Context(), plugins.IMCardActionEvent{PluginID: "solir.dingtalk", ChatID: "other", TargetID: "ap-low-1", Decision: "approved", Actor: "Alice"}); err == nil {
		t.Fatal("other channel resolved approval")
	}

	if err := gw.handlePluginIMCardAction(context.Background(), plugins.IMCardActionEvent{
		PluginID: "solir.dingtalk",
		ChatID:   "cid-ops",
		TargetID: "ap-low-1",
		Decision: "approved",
		Actor:    "Alice",
	}); err != nil {
		t.Fatalf("expected non-redline approval to succeed when toggle is on, got: %v", err)
	}
	if got := gw.approvalSnapshot("ap-low-1").GetStatus(); got != clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED {
		t.Fatalf("expected APPROVED, got %v", got)
	}

	highRec := &clefpb.ApprovalRecord{
		ApprovalId:  "ap-high-1",
		ProjectId:   "proj-1",
		SessionId:   "sess-1",
		Kind:        clefpb.ApprovalKind_APPROVAL_KIND_PATH_ACCESS,
		RiskLevel:   clefpb.RiskLevel_RISK_LEVEL_HIGH,
		Action:      "grant_path",
		ImpactScope: "~/.ssh",
		Status:      clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING,
		Title:       "~/.ssh",
	}
	gw.recordApproval(highRec)

	err = gw.handlePluginIMCardAction(context.Background(), plugins.IMCardActionEvent{
		PluginID: "solir.dingtalk",
		ChatID:   "cid-ops",
		TargetID: "ap-high-1",
		Decision: "approved",
		Actor:    "Alice",
	})
	if err == nil || !strings.Contains(err.Error(), "INV-09") {
		t.Fatalf("expected INV-09 redline rejection, got: %v", err)
	}
	if got := gw.approvalSnapshot("ap-high-1").GetStatus(); got != clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
		t.Fatalf("redline approval must stay PENDING, got %v", got)
	}
}

func TestPluginIMCallbackResolvesDecisionGate(t *testing.T) {
	gw := newPluginIMTestGateway(t, t.TempDir(), t.TempDir())
	defer func() { _ = gw.Close() }()

	installBuiltinPluginForTest(t, gw, "solir.feishu", map[string]string{"default_chat_id": "oc-1", "allow_non_redline_approval": "true"})
	if _, _, err := gw.orch.RegisterGate(gateQuestion("proj-dag", "gate-release", "Release Signoff", "Proceed?"), nil); err != nil {
		t.Fatal(err)
	}
	if err := gw.handlePluginIMCardAction(context.Background(), plugins.IMCardActionEvent{
		PluginID:  "solir.feishu",
		ChatID:    "oc-1",
		ProjectID: "proj-dag",
		TargetID:  "gate-release",
		Decision:  "approved",
		Actor:     "Bob",
	}); err != nil {
		t.Fatalf("resolveDecisionGateFromIM failed: %v", err)
	}
	snap := gw.orch.GetDAG("proj-dag")
	if len(snap.GetGates()) != 1 || !snap.GetGates()[0].GetResolved() || !snap.GetGates()[0].GetApproved() {
		t.Fatalf("expected gate approved, got %+v", snap.GetGates())
	}
}

func TestMigrateLegacyIMChannelsToPlugins(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	metaDir := filepath.Join(solirHome, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		t.Fatal(err)
	}
	legacyState := persistedGatewayState{
		ImChannels: []legacyIMChannelRecord{
			{
				ID:                      "ch-dt",
				Provider:                "dingtalk",
				AppID:                   "ding-legacy-1",
				DefaultChatID:           "cid-legacy",
				Enabled:                 true,
				AllowNonRedlineApproval: true,
			},
			{
				ID:                      "ch-fs",
				Provider:                "feishu",
				AppID:                   "cli_legacy_1",
				DefaultChatID:           "oc_legacy",
				Enabled:                 false,
				AllowNonRedlineApproval: false,
			},
		},
	}
	raw, err := json.Marshal(legacyState)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(metaDir, "gateway_state.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	gw := newPluginIMTestGateway(t, solirHome, userHome)
	defer func() { _ = gw.Close() }()

	dtEntry := findPluginEntryByID(gw.pluginsReg.List(), "solir.dingtalk")
	if dtEntry == nil || !dtEntry.GetInstalled() || !dtEntry.GetEnabled() {
		t.Fatalf("expected migrated solir.dingtalk installed & enabled, got %+v", dtEntry)
	}
	if dtEntry.GetConfigValues()["client_id"] != "ding-legacy-1" || dtEntry.GetConfigValues()["default_chat_id"] != "cid-legacy" || dtEntry.GetConfigValues()["allow_non_redline_approval"] != "true" {
		t.Fatalf("unexpected migrated dingtalk config: %+v", dtEntry.GetConfigValues())
	}

	fsEntry := findPluginEntryByID(gw.pluginsReg.List(), "solir.feishu")
	if fsEntry == nil || !fsEntry.GetInstalled() || fsEntry.GetEnabled() {
		t.Fatalf("expected migrated solir.feishu installed & disabled, got %+v", fsEntry)
	}
	if fsEntry.GetConfigValues()["app_id"] != "cli_legacy_1" || fsEntry.GetConfigValues()["default_chat_id"] != "oc_legacy" {
		t.Fatalf("unexpected migrated feishu config: %+v", fsEntry.GetConfigValues())
	}
}
