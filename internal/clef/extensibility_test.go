package clef

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"github.com/SkyMythos-ai/skybot/internal/httpbody"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/automations"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func newStageCGateway(t *testing.T) (*Gateway, string, string) {
	t.Helper()
	solirHome := t.TempDir()
	userHome := t.TempDir()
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
	t.Cleanup(func() {
		_ = gw.Close()
	})
	return gw, solirHome, userHome
}

func invokeDirectOp(t *testing.T, gw *Gateway, op clefpb.ClefOp, reqMsg proto.Message) (proto.Message, error) {
	t.Helper()
	return invokePeerOp(t, gw, PeerContext{Transport: "unix-socket"}, op, reqMsg)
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
	gw.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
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

type testGatewayPluginRuntime struct {
	id      string
	started bool
}

func (r *testGatewayPluginRuntime) ID() string { return r.id }

func (r *testGatewayPluginRuntime) Start(_ context.Context, _ map[string]string, _ func(string) (string, bool)) error {
	r.started = true
	return nil
}

func (r *testGatewayPluginRuntime) Stop() error {
	r.started = false
	return nil
}

func (r *testGatewayPluginRuntime) Reconfigure(_ context.Context, _ map[string]string, _ func(string) (string, bool)) error {
	return nil
}

func (r *testGatewayPluginRuntime) TestConnection(_ context.Context, _ map[string]string, getSecret func(string) (string, bool)) (*clefpb.PluginTestConnectionResponse, error) {
	tok, ok := getSecret("solir.plugin.mock.token")
	if !ok || tok == "" {
		return &clefpb.PluginTestConnectionResponse{
			PluginId: r.id,
			Ok:       false,
			State:    clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_AUTH_ERROR,
			Message:  "token missing",
		}, nil
	}
	return &clefpb.PluginTestConnectionResponse{
		PluginId:     r.id,
		Ok:           true,
		State:        clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED,
		AccountLabel: "mock-acct",
		Message:      "ok",
	}, nil
}

func (r *testGatewayPluginRuntime) Status(_ map[string]string, getSecret func(string) (string, bool)) *clefpb.PluginRuntimeStatus {
	tok, ok := getSecret("solir.plugin.mock.token")
	if !r.started {
		return &clefpb.PluginRuntimeStatus{State: clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED}
	}
	if !ok || tok == "" {
		return &clefpb.PluginRuntimeStatus{State: clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED}
	}
	return &clefpb.PluginRuntimeStatus{
		State:        clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED,
		AccountLabel: "mock-acct",
	}
}

func (r *testGatewayPluginRuntime) Tools() []plugins.PluginToolSpec {
	return []plugins.PluginToolSpec{
		{
			PluginID: r.id,
			RiskTier: plugins.ToolRiskRead,
			Def: mcp.ToolDef{
				Name:        "mock_plugin_echo",
				Label:       "Mock Plugin Echo",
				Description: "Echoes input and tests scrubber",
				Parameters:  map[string]any{"type": "object"},
			},
		},
	}
}

func (r *testGatewayPluginRuntime) InvokeTool(_ context.Context, call plugins.PluginToolCall) (mcp.ToolResult, error) {
	return mcp.TextToolResult("secret=secret-plugin-val-99999 input="+string(call.Input), nil), nil
}

func (r *testGatewayPluginRuntime) HandleAction(_ context.Context, panelID, action, payloadJSON string) (*clefpb.PluginActionResponse, error) {
	return &clefpb.PluginActionResponse{
		PluginId:   r.id,
		Ok:         true,
		Message:    panelID + ":" + action,
		ResultJson: payloadJSON,
	}, nil
}

func TestStageCPluginRuntimeUDSToolsAndTakeover(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	rt := &testGatewayPluginRuntime{id: "demo.runtime-plugin"}
	gw.pluginMgr.RegisterRuntime(rt)

	seed := make([]byte, ed25519.SeedSize)
	seed[0] = 99
	edPriv := ed25519.NewKeyFromSeed(seed)
	mlSeed := sha256.Sum256([]byte("test-stagec-runtime-ml-seed"))
	_, mlPriv := plugins.GenerateDeterministicMLDSA87Key(mlSeed)

	manifest := plugins.PluginManifest{
		ID:           rt.id,
		Name:         "Runtime Mock",
		Version:      "1.0.0",
		Capabilities: []string{"network_egress"},
		ConfigSchema: []plugins.PluginConfigFieldSpec{
			{Key: "endpoint", LabelKey: "mock.endpoint", Kind: "text", DefaultValue: "api.mock.local"},
			{Key: "token", LabelKey: "mock.token", Kind: "secret", KeychainRef: "solir.plugin.mock.token", Required: true},
		},
	}
	bundle, err := plugins.SignLocalBundle(edPriv, mlPriv, manifest)
	if err != nil {
		t.Fatal(err)
	}
	fp := auth.CanonicalPermissionFingerprint(manifest.Capabilities)

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL, &clefpb.PluginInstallRequest{
		PluginId:           manifest.ID,
		ManifestJson:       bundle.ManifestJSON,
		Ed25519SigHex:      bundle.Ed25519SigHex,
		MlDsa_87SigHex:     bundle.MLDSA87SigHex,
		Ed25519PubHex:      bundle.Ed25519PubHex,
		MlDsa_87PubHex:     bundle.MLDSA87PubHex,
		ConsentFingerprint: fp,
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_CONFIGURE, &clefpb.PluginConfigureRequest{
		PluginId:     manifest.ID,
		ConfigValues: map[string]string{"token": "raw-secret-rejected"},
	}); err == nil {
		t.Fatal("expected CLEF_OP_PLUGINS_CONFIGURE to reject secret field")
	}

	cfgRespMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_CONFIGURE, &clefpb.PluginConfigureRequest{
		PluginId:     manifest.ID,
		ConfigValues: map[string]string{"endpoint": "custom.mock.local"},
	})
	if err != nil {
		t.Fatal(err)
	}
	cfgEntry := cfgRespMsg.(*clefpb.PluginEntry)
	if cfgEntry.GetConfigValues()["endpoint"] != "custom.mock.local" {
		t.Fatalf("expected configured endpoint custom.mock.local, got %+v", cfgEntry.GetConfigValues())
	}

	revBefore := gw.pluginToolsRevision()
	gw.ApplyHostSecrets(map[string]string{"solir.plugin.mock.token": "secret-plugin-val-99999"}, nil)
	if gw.pluginToolsRevision() < revBefore {
		t.Fatalf("expected tools revision >= %d", revBefore)
	}

	listMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_LIST, &clefpb.PluginsListRequest{})
	if err != nil {
		t.Fatal(err)
	}
	var foundEntry *clefpb.PluginEntry
	for _, entry := range listMsg.(*clefpb.PluginsListResponse).GetPlugins() {
		if entry.GetId() == manifest.ID {
			foundEntry = entry
			break
		}
	}
	if foundEntry == nil || !foundEntry.GetRuntimeStatus().GetConfiguredRefs()["solir.plugin.mock.token"] {
		t.Fatalf("expected configured_refs=true in list entry, got %+v", foundEntry)
	}

	testMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_TEST_CONNECTION, &clefpb.PluginTestConnectionRequest{
		PluginId: manifest.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	testResp := testMsg.(*clefpb.PluginTestConnectionResponse)
	if !testResp.GetOk() || testResp.GetAccountLabel() != "mock-acct" {
		t.Fatalf("unexpected test connection response: %+v", testResp)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_RECONNECT, &clefpb.PluginReconnectRequest{
		PluginId: manifest.ID,
	}); err != nil {
		t.Fatal(err)
	}

	actMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_ACTION, &clefpb.PluginActionRequest{
		PluginId:    manifest.ID,
		PanelId:     "panel-1",
		Action:      "sync",
		PayloadJson: `{"k":"v"}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	if actResp := actMsg.(*clefpb.PluginActionResponse); !actResp.GetOk() || actResp.GetMessage() != "panel-1:sync" {
		t.Fatalf("unexpected plugin action response: %+v", actResp)
	}

	sessMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title: "Plugin Host Session",
	})
	if err != nil {
		t.Fatal(err)
	}
	sess := sessMsg.(*clefpb.Session)
	gw.activateSessionReturnRoute(sess.GetId(), manifest.ID)

	takeoverMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_TAKEOVER_LOCAL, &clefpb.SessionTakeoverLocalRequest{
		SessionId: sess.GetId(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if takeoverMsg.(*clefpb.Session).GetReturnRouteActive() {
		t.Fatal("expected ReturnRouteActive cleared after takeover")
	}

	gw.coordBinaryOverride = "/bin/echo"
	coordCfg, _, err := gw.prepareCoordinatorForRun(sess.GetId())
	if err != nil {
		t.Fatal(err)
	}
	geminiPrompt := buildCoordinatorPromptForCLI("gemini", coordCfg)
	if !strings.Contains(geminiPrompt, "mock_plugin_echo") {
		t.Fatalf("expected gemini prompt to include mock_plugin_echo, got %s", geminiPrompt)
	}

	k1 := computeCodexWorkerIsolationKey("default", coordCfg, "/tmp/h", nil, nil, 1)
	k2 := computeCodexWorkerIsolationKey("default", coordCfg, "/tmp/h", nil, nil, 2)
	if k1 == k2 {
		t.Fatal("expected computeCodexWorkerIsolationKey to change when pluginToolsRev increments")
	}

	udsClient := &http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", coordCfg.SocketPath)
			},
		},
	}
	toolsReq, err := http.NewRequest(http.MethodGet, "http://unix/tools", nil)
	if err != nil {
		t.Fatal(err)
	}
	toolsReq.Header.Set("Authorization", "Bearer "+coordCfg.Token)
	_, toolsBodyRaw, err := httpbody.Do(udsClient, toolsReq, 4<<20)
	if err != nil {
		t.Fatal(err)
	}
	var defs []mcp.ToolDef
	if err := json.Unmarshal(toolsBodyRaw, &defs); err != nil {
		t.Fatal(err)
	}
	hasEcho := false
	for _, d := range defs {
		if d.Name == "mock_plugin_echo" {
			hasEcho = true
			break
		}
	}
	if !hasEcho {
		t.Fatalf("expected UDS /tools to include mock_plugin_echo, got %+v", defs)
	}

	callBody, _ := json.Marshal(map[string]any{
		"id":    "call-1",
		"name":  "mock_plugin_echo",
		"input": map[string]string{"hello": "world"},
	})
	callReq, err := http.NewRequest(http.MethodPost, "http://unix/tool", bytes.NewReader(callBody))
	if err != nil {
		t.Fatal(err)
	}
	callReq.Header.Set("Authorization", "Bearer "+coordCfg.Token)
	callReq.Header.Set("Content-Type", "application/json")
	_, callBodyRaw, err := httpbody.Do(udsClient, callReq, 4<<20)
	if err != nil {
		t.Fatal(err)
	}
	var toolRes mcp.ToolResult
	if err := json.Unmarshal(callBodyRaw, &toolRes); err != nil {
		t.Fatal(err)
	}
	if len(toolRes.Content) != 1 || strings.Contains(toolRes.Content[0].Text, "secret-plugin-val-99999") {
		t.Fatalf("expected scrubbed plugin tool output, got %+v", toolRes)
	}
}

func newCoordinatorUDSClient(socketPath string) *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", socketPath)
			},
		},
	}
}

func postCoordinatorUDSTool(t *testing.T, client *http.Client, coordCfg coordRunConfig, callID, name string, input map[string]any) (int, mcp.ToolResult, string) {
	t.Helper()
	rawBody, err := json.Marshal(map[string]any{
		"id":    callID,
		"name":  name,
		"input": input,
	})
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, "http://unix/tool", bytes.NewReader(rawBody))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+coordCfg.Token)
	req.Header.Set("Content-Type", "application/json")
	status, body, err := httpbody.Do(client, req, 4<<20)
	if err != nil {
		t.Fatal(err)
	}
	var out mcp.ToolResult
	if status == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			t.Fatal(err)
		}
	}
	return status, out, strings.TrimSpace(string(body))
}

func TestPhase2GitHubPluginClefBridgeAndApproval(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	defer func() { _ = gw.Close() }()

	listMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_LIST, &clefpb.PluginsListRequest{})
	if err != nil {
		t.Fatal(err)
	}
	var ghEntry *clefpb.PluginEntry
	for _, entry := range listMsg.(*clefpb.PluginsListResponse).GetPlugins() {
		if entry.GetId() == "solir.github" {
			ghEntry = entry
			break
		}
	}
	if ghEntry == nil || len(ghEntry.GetConfigSchema()) < 5 {
		t.Fatalf("expected solir.github with 5+ config fields, got %+v", ghEntry)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL, &clefpb.PluginInstallRequest{
		PluginId:           "solir.github",
		ConsentFingerprint: ghEntry.GetPermissionFingerprint(),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_TOGGLE, &clefpb.PluginToggleRequest{
		PluginId: "solir.github",
		Enabled:  true,
	}); err != nil {
		t.Fatal(err)
	}

	sessMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title: "GitHub Bridge Session",
	})
	if err != nil {
		t.Fatal(err)
	}
	sess := sessMsg.(*clefpb.Session)
	gw.coordBinaryOverride = "/bin/echo"
	coordCfg, _, err := gw.prepareCoordinatorForRun(sess.GetId())
	if err != nil {
		t.Fatal(err)
	}
	geminiPrompt := buildCoordinatorPromptForCLI("gemini", coordCfg)
	if !strings.Contains(geminiPrompt, "github_get_pr_status") || !strings.Contains(geminiPrompt, "github_merge_pr") {
		t.Fatalf("expected gemini prompt to include github tools, got %s", geminiPrompt)
	}

	udsClient := newCoordinatorUDSClient(coordCfg.SocketPath)
	bindCode, bindRes, bindErrText := postCoordinatorUDSTool(t, udsClient, coordCfg, "bind-pr", "github_manage_session_prs", map[string]any{
		"action": "attach",
		"pr":     "https://github.com/octo/skybot/pull/77",
	})
	if bindCode != http.StatusOK || len(bindRes.Content) == 0 {
		t.Fatalf("bind PR tool failed: code=%d err=%q res=%+v", bindCode, bindErrText, bindRes)
	}

	gw.stateMu.RLock()
	boundURLs := append([]string(nil), gw.sessionsMeta[sess.GetId()].GetBoundPrUrls()...)
	gw.stateMu.RUnlock()
	if len(boundURLs) != 1 || boundURLs[0] != "https://github.com/octo/skybot/pull/77" {
		t.Fatalf("expected session BoundPrUrls updated, got %+v", boundURLs)
	}

	mergeCode, _, mergeErrText := postCoordinatorUDSTool(t, udsClient, coordCfg, "merge-pr", "github_merge_pr", map[string]any{
		"pr": "octo/skybot#77",
	})
	if mergeCode != http.StatusBadRequest || !strings.Contains(strings.ToLower(mergeErrText), "approval") {
		t.Fatalf("expected INV-09 approval error for unapproved github_merge_pr, got code=%d body=%q", mergeCode, mergeErrText)
	}
}

func installAndEnableBuiltinPlugin(t *testing.T, gw *Gateway, pluginID string) *clefpb.PluginEntry {
	t.Helper()
	listMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_LIST, &clefpb.PluginsListRequest{})
	if err != nil {
		t.Fatal(err)
	}
	var target *clefpb.PluginEntry
	for _, entry := range listMsg.(*clefpb.PluginsListResponse).GetPlugins() {
		if entry.GetId() == pluginID {
			target = entry
			break
		}
	}
	if target == nil {
		t.Fatalf("builtin plugin %q not listed", pluginID)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL, &clefpb.PluginInstallRequest{
		PluginId:           pluginID,
		ConsentFingerprint: target.GetPermissionFingerprint(),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_PLUGINS_TOGGLE, &clefpb.PluginToggleRequest{
		PluginId: pluginID,
		Enabled:  true,
	}); err != nil {
		t.Fatal(err)
	}
	return target
}

func TestPhase3DualFeishuLarkBridgeAndAntiLeakTakeover(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	defer func() { _ = gw.Close() }()

	installAndEnableBuiltinPlugin(t, gw, "solir.feishu")
	installAndEnableBuiltinPlugin(t, gw, "solir.lark")

	sessMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title: "Dual IM Host Session",
	})
	if err != nil {
		t.Fatal(err)
	}
	hostSess := sessMsg.(*clefpb.Session)
	gw.coordBinaryOverride = "/bin/echo"
	coordCfg, _, err := gw.prepareCoordinatorForRun(hostSess.GetId())
	if err != nil {
		t.Fatal(err)
	}
	geminiPrompt := buildCoordinatorPromptForCLI("gemini", coordCfg)
	for _, toolName := range []string{"feishu_send_message", "feishu_list_chats", "lark_send_message", "lark_list_chats"} {
		if !strings.Contains(geminiPrompt, toolName) {
			t.Fatalf("expected gemini prompt to contain %q, got %s", toolName, geminiPrompt)
		}
	}

	entered, release := make(chan struct{}), make(chan struct{})
	defer close(release)
	gw.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.Prompt == "run tests on PR 42" {
			close(entered)
			select {
			case <-release:
			case <-ctx.Done():
				return parsedCLIOutput{}, ctx.Err()
			}
		}
		return parsedCLIOutput{}, nil
	}
	imSid, err := gw.handleIMInboundEvent(context.Background(), plugins.IMInboundEvent{
		PluginID:  "solir.feishu",
		ChatID:    "oc_chat_cn",
		ThreadID:  "om_root_cn",
		MessageID: "om_msg_1",
		SenderID:  "ou_sender_1",
		Text:      "run tests on PR 42",
	})
	if err != nil || imSid == "" {
		t.Fatalf("handleIMInboundEvent failed: sid=%q err=%v", imSid, err)
	}
	dupSid, err := gw.handleIMInboundEvent(context.Background(), plugins.IMInboundEvent{
		PluginID:  "solir.feishu",
		ChatID:    "oc_chat_cn",
		ThreadID:  "om_root_cn",
		MessageID: "om_msg_1",
		SenderID:  "ou_sender_1",
		Text:      "duplicate delivery",
	})
	if err != nil || dupSid != "" {
		t.Fatalf("expected duplicate IM event ignored, got sid=%q err=%v", dupSid, err)
	}

	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("IM turn did not start")
	}
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{SessionId: imSid, Prompt: "premature takeover"}); err == nil {
		t.Fatal("local turn overlapped IM execution")
	}
	snap := gw.sessionSnapshot(imSid)
	if snap == nil || !snap.GetReturnRouteActive() || snap.GetReturnRoutePluginId() != "solir.feishu" {
		t.Fatalf("expected active solir.feishu return route on %q, got %+v", imSid, snap)
	}
	release <- struct{}{}
	gw.asyncWG.Wait()
	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: imSid,
		Prompt:    "continue locally in Solir",
	}); err != nil {
		t.Fatal(err)
	}
	afterLocal := gw.sessionSnapshot(imSid)
	if afterLocal == nil || afterLocal.GetReturnRouteActive() {
		t.Fatalf("expected ReturnRouteActive cleared on local client send, got %+v", afterLocal)
	}
}

func TestPhase4SlackPluginBridgeAndTools(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	defer func() { _ = gw.Close() }()

	installAndEnableBuiltinPlugin(t, gw, "solir.slack")

	sessMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title: "Slack Host Session",
	})
	if err != nil {
		t.Fatal(err)
	}
	hostSess := sessMsg.(*clefpb.Session)
	gw.coordBinaryOverride = "/bin/echo"
	coordCfg, _, err := gw.prepareCoordinatorForRun(hostSess.GetId())
	if err != nil {
		t.Fatal(err)
	}
	geminiPrompt := buildCoordinatorPromptForCLI("gemini", coordCfg)
	for _, toolName := range []string{"slack_send_message", "slack_reply_thread", "slack_list_channels", "slack_list_history", "slack_bind_session_route"} {
		if !strings.Contains(geminiPrompt, toolName) {
			t.Fatalf("expected gemini prompt to contain %q, got %s", toolName, geminiPrompt)
		}
	}

	imSid, err := gw.handleIMInboundEvent(context.Background(), plugins.IMInboundEvent{
		PluginID:  "solir.slack",
		ChatID:    "C_ENG",
		ThreadID:  "1730.0",
		MessageID: "1730.1",
		SenderID:  "U_DEV",
		Text:      "check slack deployment",
	})
	if err != nil || imSid == "" {
		t.Fatalf("handleIMInboundEvent failed for slack: sid=%q err=%v", imSid, err)
	}
	snap := gw.sessionSnapshot(imSid)
	if snap == nil || !snap.GetReturnRouteActive() || snap.GetReturnRoutePluginId() != "solir.slack" {
		t.Fatalf("expected active solir.slack return route, got %+v", snap)
	}
}
