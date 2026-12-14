package clef

import (
	"context"
	"crypto/ed25519"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/automations"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func newStageCGateway(t *testing.T) (*Gateway, string, string) {
	t.Helper()
	solirHome := t.TempDir()
	userHome := t.TempDir()
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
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
		Auth:      authMgr,
		Trust:     trust,
		Bus:       bus.NewEventBus(64),
		Sessions:  sessions,
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = gw.Close()
	})
	return gw, solirHome, userHome
}

func invokeDirectOp(t *testing.T, gw *Gateway, op clefpb.ClefOp, reqMsg proto.Message) (proto.Message, error) {
	t.Helper()
	var payload []byte
	if reqMsg != nil {
		raw, err := proto.Marshal(reqMsg)
		if err != nil {
			t.Fatal(err)
		}
		payload = raw
	}
	handler, ok := gw.handlers[op]
	if !ok {
		t.Fatalf("missing handler for op %s", op.String())
	}
	return handler(context.Background(), &peerConn{peer: PeerContext{Transport: "unix-socket"}}, &clefpb.RpcRequest{
		ReqId:   "req-stagec",
		Op:      op,
		Payload: payload,
	})
}

func TestStageCHooksFailClosedAndTrustedExecution(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	projDir := filepath.Join(userHome, "demo-repo")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	yamlCfg := "hooks:\n  - id: lint-hook\n    name: Lint Check\n    event: preToolUse\n    command: /bin/echo\n    args:\n      - hook-ran-ok\n"
	if err := os.WriteFile(filepath.Join(projDir, "solir.yaml"), []byte(yamlCfg), 0o600); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-1"] = &clefpb.Project{Id: "proj-1", Name: "Demo", Dir: projDir}
	gw.stateMu.Unlock()

	msg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_HOOKS_LIST, &clefpb.HooksListRequest{ProjectId: "proj-1"})
	if err != nil {
		t.Fatal(err)
	}
	listResp := msg.(*clefpb.HooksListResponse)
	if len(listResp.GetHooks()) != 1 {
		t.Fatalf("expected 1 hook, got %d", len(listResp.GetHooks()))
	}
	hook := listResp.GetHooks()[0]
	if hook.GetTrustStatus() != clefpb.HookTrustStatus_HOOK_TRUST_STATUS_UNTRUSTED {
		t.Fatalf("expected untrusted hook, got %v", hook.GetTrustStatus())
	}

	testMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_HOOKS_TEST, &clefpb.HooksTestRequest{
		HookId:    "lint-hook",
		ProjectId: "proj-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	testResp := testMsg.(*clefpb.HooksTestResponse)
	if testResp.GetExecuted() || !testResp.GetBlockedUntrusted() {
		t.Fatalf("expected untrusted hook to be blocked, got %+v", testResp)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_SET, &clefpb.TrustLedgerSetRequest{
		Id:            hook.GetId(),
		Kind:          clefpb.TrustEntryKind_TRUST_ENTRY_KIND_LIFECYCLE_HOOK,
		SubjectPath:   hook.GetSourcePath(),
		ContentSha256: hook.GetContentSha256(),
		Trusted:       true,
	}); err != nil {
		t.Fatal(err)
	}

	trustedMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_HOOKS_TEST, &clefpb.HooksTestRequest{
		HookId:    "lint-hook",
		ProjectId: "proj-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	trustedResp := trustedMsg.(*clefpb.HooksTestResponse)
	if !trustedResp.GetExecuted() || trustedResp.GetBlockedUntrusted() || !strings.Contains(trustedResp.GetStdout(), "hook-ran-ok") {
		t.Fatalf("expected trusted hook execution output, got %+v", trustedResp)
	}
}

func TestStageCAutomationPrecheckSkipsZeroTokensAndRecordsHistory(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	llmCalled := false
	gw.toolExecHook = func(_ context.Context, _, _, _, _ string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		llmCalled = true
		return parsedCLIOutput{}, nil
	}

	upsertMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT, &clefpb.Automation{
		Id:             "auto-precheck",
		Name:           "Git Change Watcher",
		ToolId:         "claude",
		Prompt:         "Summarize local git diff",
		Schedule:       "*/15 * * * *",
		TriggerKind:    "cron",
		PrecheckCmd:    "exit 1",
		MaxConcurrency: 1,
		WakeSettleSec:  30,
		Enabled:        true,
	})
	if err != nil {
		t.Fatal(err)
	}
	saved := upsertMsg.(*clefpb.Automation)
	if saved.GetPrecheckCmd() != "exit 1" || saved.GetTriggerKind() != "cron" {
		t.Fatalf("expected precheck and trigger persisted, got %+v", saved)
	}

	runMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_AUTOMATIONS_RUN, &clefpb.RunAutomationRequest{
		AutomationId: "auto-precheck",
	})
	if err != nil {
		t.Fatal(err)
	}
	turnEv := runMsg.(*clefpb.TurnEvent)
	if turnEv.GetSessionId() != "" {
		t.Fatalf("expected skipped precheck to create no session, got %q", turnEv.GetSessionId())
	}
	if llmCalled {
		t.Fatalf("expected zero LLM turns when precheck exits non-zero")
	}

	histMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_AUTOMATIONS_RUN_HISTORY, &clefpb.AutomationRunHistoryRequest{
		AutomationId: "auto-precheck",
		Limit:        10,
	})
	if err != nil {
		t.Fatal(err)
	}
	hist := histMsg.(*clefpb.AutomationRunHistoryResponse)
	if len(hist.GetRuns()) != 1 || hist.GetRuns()[0].GetStatus() != automations.StatusSkippedPrecheck {
		t.Fatalf("expected skipped_precheck history record, got %+v", hist.GetRuns())
	}
}

func TestStageCPluginMarketplaceInstallAndAntiEscalationGate(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	listMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_LIST, &clefpb.PluginsListRequest{})
	if err != nil {
		t.Fatal(err)
	}
	catalog := listMsg.(*clefpb.PluginsListResponse).GetPlugins()
	if len(catalog) < 3 {
		t.Fatalf("expected at least 3 built-in catalog plugins, got %d", len(catalog))
	}

	seed := make([]byte, ed25519.SeedSize)
	seed[0] = 42
	edPriv := ed25519.NewKeyFromSeed(seed)
	var mlSeed [32]byte
	mlSeed[0] = 7
	_, mlPriv := plugins.GenerateDeterministicMLDSA87Key(mlSeed)

	v1 := plugins.PluginManifest{
		ID:           "demo.trusted-lens",
		Name:         "Trusted Lens",
		Version:      "1.0.0",
		Description:  "Read-only lens",
		Author:       "Solir QA",
		Capabilities: []string{"workspace_read"},
	}
	b1, err := plugins.SignLocalBundle(edPriv, mlPriv, v1)
	if err != nil {
		t.Fatal(err)
	}
	fp1 := auth.CanonicalPermissionFingerprint(v1.Capabilities)
	installMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL, &clefpb.PluginInstallRequest{
		PluginId:           v1.ID,
		ManifestJson:       b1.ManifestJSON,
		Ed25519SigHex:      b1.Ed25519SigHex,
		MlDsa_87SigHex:     b1.MLDSA87SigHex,
		Ed25519PubHex:      b1.Ed25519PubHex,
		MlDsa_87PubHex:     b1.MLDSA87PubHex,
		ConsentFingerprint: fp1,
	})
	if err != nil {
		t.Fatal(err)
	}
	installed := installMsg.(*clefpb.PluginEntry)
	if !installed.GetInstalled() || !installed.GetSignatureVerified() {
		t.Fatalf("expected verified installed plugin, got %+v", installed)
	}

	v2 := v1
	v2.Version = "1.1.0"
	v2.Capabilities = []string{"workspace_read", "network_egress"}
	b2, err := plugins.SignLocalBundle(edPriv, mlPriv, v2)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_UPDATE, &clefpb.PluginUpdateRequest{
		PluginId:           v2.ID,
		ManifestJson:       b2.ManifestJSON,
		Ed25519SigHex:      b2.Ed25519SigHex,
		MlDsa_87SigHex:     b2.MLDSA87SigHex,
		Ed25519PubHex:      b2.Ed25519PubHex,
		MlDsa_87PubHex:     b2.MLDSA87PubHex,
		ConsentFingerprint: fp1,
		ReconsentApproved:  false,
	}); err == nil {
		t.Fatalf("expected anti-privilege-escalation gate to block update without re-consent")
	}

	fp2 := auth.CanonicalPermissionFingerprint(v2.Capabilities)
	updatedMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_UPDATE, &clefpb.PluginUpdateRequest{
		PluginId:           v2.ID,
		ManifestJson:       b2.ManifestJSON,
		Ed25519SigHex:      b2.Ed25519SigHex,
		MlDsa_87SigHex:     b2.MLDSA87SigHex,
		Ed25519PubHex:      b2.Ed25519PubHex,
		MlDsa_87PubHex:     b2.MLDSA87PubHex,
		ConsentFingerprint: fp2,
		ReconsentApproved:  true,
	})
	if err != nil {
		t.Fatalf("expected re-consented update to succeed: %v", err)
	}
	updated := updatedMsg.(*clefpb.PluginEntry)
	if updated.GetVersion() != "1.1.0" || updated.GetUpdateGrowsAccess() {
		t.Fatalf("expected updated v1.1.0 without pending growth, got %+v", updated)
	}
}

func TestStageCConfigImportGatedByDiscoveryGrant(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	claudeDir := filepath.Join(userHome, ".claude")
	if err := os.MkdirAll(claudeDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(claudeDir, "CLAUDE.md"), []byte("# Claude rules\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	deniedMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_PREVIEW, &clefpb.ConfigImportPreviewRequest{
		Sources: []string{"claude"},
	})
	if err != nil {
		t.Fatal(err)
	}
	denied := deniedMsg.(*clefpb.ConfigImportPreviewResponse)
	if denied.GetDiscoveryGranted() || len(denied.GetCandidates()) != 0 {
		t.Fatalf("expected fail-closed preview without discovery grant, got %+v", denied)
	}

	if _, err := gw.cfg.Policy.SetDiscovery(true, false); err != nil {
		t.Fatal(err)
	}
	previewMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_PREVIEW, &clefpb.ConfigImportPreviewRequest{
		Sources: []string{"claude"},
	})
	if err != nil {
		t.Fatal(err)
	}
	preview := previewMsg.(*clefpb.ConfigImportPreviewResponse)
	if !preview.GetDiscoveryGranted() || len(preview.GetCandidates()) == 0 {
		t.Fatalf("expected candidates after discovery grant, got %+v", preview)
	}

	applyMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_APPLY, &clefpb.ConfigImportApplyRequest{
		CandidateIds: []string{preview.GetCandidates()[0].GetId()},
	})
	if err != nil {
		t.Fatal(err)
	}
	applyResp := applyMsg.(*clefpb.ConfigImportApplyResponse)
	if applyResp.GetImportedCount() != 1 {
		t.Fatalf("expected 1 imported candidate, got %+v", applyResp)
	}
}
