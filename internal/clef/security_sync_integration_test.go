package clef

import (
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/rejoin"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

type testGatewayEnv struct {
	solirHome string
	userHome  string
	policy    *sandbox.PolicyStore
	sessions  *sessionlog.Store
	eb        *bus.EventBus
	gw        *Gateway
}

func newTestGatewayEnv(t *testing.T, solirHome, userHome string) *testGatewayEnv {
	t.Helper()
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	sessStore, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	toolMgr, err := tools.OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	eb := bus.NewEventBus(64)
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Trust:     trust,
		Bus:       eb,
		Sessions:  sessStore,
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = gw.Close() })
	return &testGatewayEnv{
		solirHome: solirHome,
		userHome:  userHome,
		policy:    policy,
		sessions:  sessStore,
		eb:        eb,
		gw:        gw,
	}
}

func dialPipePeer(t *testing.T, gw *Gateway, peer PeerContext) net.Conn {
	t.Helper()
	conn, stop := startPeerPipe(t, gw, peer)
	t.Cleanup(stop)
	return conn
}

func callPipeRPC(t *testing.T, conn net.Conn, reqID string, op clefpb.ClefOp, msg proto.Message) *clefpb.RpcResponse {
	t.Helper()
	return callKeyedRPC(t, conn, reqID, "", op, msg)
}

func callKeyedRPC(t *testing.T, conn net.Conn, reqID, key string, op clefpb.ClefOp, msg proto.Message) *clefpb.RpcResponse {
	t.Helper()
	var payload []byte
	if msg != nil {
		var err error
		payload, err = proto.Marshal(msg)
		if err != nil {
			t.Fatal(err)
		}
	}
	raw, err := proto.Marshal(&clefpb.RpcRequest{ReqId: reqID, Op: op, Payload: payload, IdempotencyKey: key})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn, bus.FrameKindRPCReq, raw); err != nil {
		t.Fatalf("EncodeFrame %s: %v", reqID, err)
	}
	for {
		kind, body, err := bus.DecodeFrame(conn)
		if err != nil {
			t.Fatalf("DecodeFrame %s: %v", reqID, err)
		}
		if kind != bus.FrameKindRPCRes {
			continue
		}
		var res clefpb.RpcResponse
		if err := proto.Unmarshal(body, &res); err != nil {
			t.Fatal(err)
		}
		if res.GetReqId() == reqID {
			return &res
		}
	}
}

func TestRemoteIrohPeerDeniedOnAllMaasOpsAndCannotEscalateProjectGrant(t *testing.T) {
	env := newTestGatewayEnv(t, t.TempDir(), t.TempDir())
	remoteConn := dialPipePeer(t, env.gw, PeerContext{
		Principal:       auth.Principal{Kind: "paired", Name: "Paired iPhone"},
		DevicePubKeyHex: strings.Repeat("c", 64),
		Transport:       "iroh-p2p",
	})

	maasOps := []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_MAAS_UPSERT_PROVIDER,
		clefpb.ClefOp_CLEF_OP_MAAS_SYNC_PROVIDER,
		clefpb.ClefOp_CLEF_OP_MAAS_UPDATE_ASSIGNMENTS,
		clefpb.ClefOp_CLEF_OP_MAAS_SET_PROVIDER_ENABLED,
		clefpb.ClefOp_CLEF_OP_MAAS_DELETE_PROVIDER,
		clefpb.ClefOp_CLEF_OP_MAAS_SET_CLI_ROUTING,
		clefpb.ClefOp_CLEF_OP_MAAS_SET_DECISION_POLICY,
	}
	for _, op := range maasOps {
		tier, ok := rejoin.RequiredTrust(op)
		if !ok || tier != rejoin.TrustLocalHostOnly {
			t.Fatalf("expected %s to be TrustLocalHostOnly, got ok=%v tier=%v", op, ok, tier)
		}
		res := callPipeRPC(t, remoteConn, "remote-"+op.String(), op, nil)
		if res.GetOk() || res.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected remote iroh-p2p rejected on %s, got %+v", op, res)
		}
	}

	ungrantedHostDir := filepath.Join(t.TempDir(), "host-workspace")
	if err := os.MkdirAll(ungrantedHostDir, 0o755); err != nil {
		t.Fatal(err)
	}
	projRes := callPipeRPC(t, remoteConn, "remote-proj-create", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "Escalate",
		Dir:  ungrantedHostDir,
	})
	if projRes.GetOk() || projRes.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
		t.Fatalf("expected remote PROJECT_CREATE for ungranted host dir to fail with PERMISSION_DENIED, got %+v", projRes)
	}
	if len(env.policy.Snapshot().PathGrants) != 0 {
		t.Fatalf("expected 0 PathGrants after remote PROJECT_CREATE, got %+v", env.policy.Snapshot().PathGrants)
	}

	localConn := dialPipePeer(t, env.gw, PeerContext{
		Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport: "unix-socket",
	})
	localProjRes := callPipeRPC(t, localConn, "local-proj-create", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "Legit Local Project",
		Dir:  ungrantedHostDir,
	})
	if !localProjRes.GetOk() {
		t.Fatalf("expected local PROJECT_CREATE to succeed, got %+v", localProjRes.GetError())
	}
	if len(env.policy.Snapshot().PathGrants) != 1 {
		t.Fatalf("expected 1 PathGrant after local PROJECT_CREATE, got %+v", env.policy.Snapshot().PathGrants)
	}
}

func TestBootstrapRespectsDiscoveryAccessFalseAndOptInGrant(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()

	skillDir := filepath.Join(userHome, ".agents", "skills", "custom-audit")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	skillContent := "---\nname: custom-audit\ndescription: Audit helper\n---\n- Check invariants\n"
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte(skillContent), 0o600); err != nil {
		t.Fatal(err)
	}
	claudeJSON := `{"mcpServers":{"docs-mcp":{"command":"npx","args":["-y","docs-mcp"]}}}`
	if err := os.WriteFile(filepath.Join(userHome, ".claude.json"), []byte(claudeJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	env := newTestGatewayEnv(t, solirHome, userHome)
	localConn := dialPipePeer(t, env.gw, PeerContext{
		Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport: "unix-socket",
	})

	bootRes := callPipeRPC(t, localConn, "boot-off", clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{})
	if !bootRes.GetOk() {
		t.Fatalf("bootstrap failed: %+v", bootRes.GetError())
	}
	var bootOff clefpb.BootstrapResponse
	if err := proto.Unmarshal(bootRes.GetPayload(), &bootOff); err != nil {
		t.Fatal(err)
	}
	if len(bootOff.GetSkills()) != 0 || len(bootOff.GetMcpServers()) != 0 {
		t.Fatalf("expected 0 scanned skills/MCPs when DiscoveryAccess=false, got skills=%d mcps=%d", len(bootOff.GetSkills()), len(bootOff.GetMcpServers()))
	}

	setDiscRes := callPipeRPC(t, localConn, "disc-on", clefpb.ClefOp_CLEF_OP_SANDBOX_SET_DISCOVERY, &clefpb.SetDiscoveryAccessRequest{
		AllowPathScan:  true,
		AllowAuthCheck: true,
	})
	if !setDiscRes.GetOk() {
		t.Fatalf("set discovery failed: %+v", setDiscRes.GetError())
	}

	bootOnRes := callPipeRPC(t, localConn, "boot-on", clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{})
	if !bootOnRes.GetOk() {
		t.Fatalf("bootstrap after opt-in failed: %+v", bootOnRes.GetError())
	}
	var bootOn clefpb.BootstrapResponse
	if err := proto.Unmarshal(bootOnRes.GetPayload(), &bootOn); err != nil {
		t.Fatal(err)
	}
	if len(bootOn.GetSkills()) != 1 || bootOn.GetSkills()[0].GetName() != "custom-audit" {
		t.Fatalf("expected 1 discovered skill after opt-in, got %+v", bootOn.GetSkills())
	}
	if len(bootOn.GetMcpServers()) != 1 || bootOn.GetMcpServers()[0].GetName() != "docs-mcp" {
		t.Fatalf("expected 1 discovered MCP server after opt-in, got %+v", bootOn.GetMcpServers())
	}
}

func TestMaasSecretsAreRAMOnlyNeverPersistedAndEnvUnsetApplied(t *testing.T) {
	env := newTestGatewayEnv(t, t.TempDir(), t.TempDir())
	localConn := dialPipePeer(t, env.gw, PeerContext{
		Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport: "unix-socket",
	})

	const providerID = "prov-ram-only"
	const secretKey = "sk-maas-ram-only-987654321"

	env.gw.ApplyHostSecrets(map[string]string{
		MaasSecretKey(providerID): secretKey,
		"OPENAI_API_KEY":          "sk-native-openai-key",
	}, nil)

	upsertRes := callPipeRPC(t, localConn, "maas-upsert", clefpb.ClefOp_CLEF_OP_MAAS_UPSERT_PROVIDER, &clefpb.UpsertMaasProviderRequest{
		Id:            providerID,
		Name:          "Gateway One",
		BaseUrl:       "https://maas.example.com/v1",
		ConnectorType: "generic",
		GatewayKind:   "generic",
		Enabled:       true,
		AutoSync:      false,
	})
	if !upsertRes.GetOk() {
		t.Fatalf("upsert maas provider failed: %+v", upsertRes.GetError())
	}
	var maasState clefpb.MaasState
	if err := proto.Unmarshal(upsertRes.GetPayload(), &maasState); err != nil {
		t.Fatal(err)
	}
	if len(maasState.GetProviders()) != 1 || !maasState.GetProviders()[0].GetHasApiKey() {
		t.Fatalf("expected provider has_api_key=true from RAM secret store, got %+v", maasState.GetProviders())
	}
	if strings.Contains(maasState.GetProviders()[0].GetApiKeyPreview(), secretKey) {
		t.Fatalf("api_key_preview leaked full secret: %q", maasState.GetProviders()[0].GetApiKeyPreview())
	}

	if _, err := os.Stat(filepath.Join(env.solirHome, "meta", "maas_keys.json")); !os.IsNotExist(err) {
		t.Fatalf("plaintext maas_keys.json must never exist on disk")
	}
	stateRaw, err := os.ReadFile(filepath.Join(env.solirHome, "meta", "gateway_state.json"))
	if err != nil {
		t.Fatalf("read gateway_state.json: %v", err)
	}
	if strings.Contains(string(stateRaw), secretKey) || strings.Contains(string(stateRaw), "sk-maas") {
		t.Fatalf("MaaS secret leaked into gateway_state.json")
	}

	routeRes := callPipeRPC(t, localConn, "maas-route", clefpb.ClefOp_CLEF_OP_MAAS_SET_CLI_ROUTING, &clefpb.SetMaasCliRoutingRequest{
		Cli:          "codex",
		Mode:         "maas",
		ProviderId:   providerID,
		DefaultModel: "gpt-5.4",
	})
	if !routeRes.GetOk() {
		t.Fatalf("set cli routing failed: %+v", routeRes.GetError())
	}

	layout, err := env.policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	ep, _ := env.gw.prepareComputerUseForRun(&clefpb.SendPromptRequest{})
	envOverlay := buildToolEnvOverlay(map[string]string{}, ep, env.gw.RuntimeSecrets(), nil)
	if _, leaked := envOverlay[MaasSecretKey(providerID)]; leaked {
		t.Fatalf("raw maas:<id> key must not leak into child env overlay")
	}
	var args []string
	envUnset, err := models.ApplyBinding(env.gw.buildMaasBindingSpec(layout.Root, "codex", "gpt-5.4"), envOverlay, &args)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(envUnset, "OPENAI_API_KEY") {
		t.Fatalf("expected OPENAI_API_KEY in envUnset, got %v", envUnset)
	}
	if _, exists := envOverlay["OPENAI_API_KEY"]; exists {
		t.Fatalf("expected OPENAI_API_KEY stripped from envOverlay when MaaS mode is active")
	}
	if envOverlay["SOLIR_MAAS_API_KEY"] != secretKey {
		t.Fatalf("expected SOLIR_MAAS_API_KEY resolved from RAM secret store")
	}
	if !strings.HasPrefix(envOverlay["CODEX_HOME"], filepath.Join(layout.Root, "maas-homes")) {
		t.Fatalf("expected CODEX_HOME under SandboxRoot/maas-homes, got %q", envOverlay["CODEX_HOME"])
	}

	if scrubbed := env.gw.scrubber.ScrubString("leak " + secretKey); strings.Contains(scrubbed, secretKey) {
		t.Fatalf("expected SecretScrubber to mask RAM MaaS secret, got %q", scrubbed)
	}

	env.gw.ApplyHostSecrets(nil, []string{MaasSecretKey(providerID)})
	if _, err := models.ApplyBinding(env.gw.buildMaasBindingSpec(layout.Root, "codex", "gpt-5.4"), map[string]string{}, &args); err == nil {
		t.Fatal("MaaS must fail closed without a key")
	}
	ssrfRes := callPipeRPC(t, localConn, "maas-ssrf", clefpb.ClefOp_CLEF_OP_MAAS_UPSERT_PROVIDER, &clefpb.UpsertMaasProviderRequest{
		Id:      "prov-ssrf",
		Name:    "SSRF",
		BaseUrl: "http://169.254.169.254/latest/meta-data",
	})
	if ssrfRes.GetOk() {
		t.Fatalf("expected SSRF metadata URL to be rejected on MAAS_UPSERT_PROVIDER")
	}
}

func TestCausalSyncReplayBarrierRestartEpochAndLazyBlockPagination(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()

	env1 := newTestGatewayEnv(t, solirHome, userHome)
	conn1 := dialPipePeer(t, env1.gw, PeerContext{
		Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport: "unix-socket",
	})

	sessRes := callPipeRPC(t, conn1, "s-create", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:  "Persisted Session",
		ToolId: "codex",
	})
	if !sessRes.GetOk() {
		t.Fatalf("create session failed: %+v", sessRes.GetError())
	}
	var createdSess clefpb.Session
	if err := proto.Unmarshal(sessRes.GetPayload(), &createdSess); err != nil {
		t.Fatal(err)
	}

	for i := 1; i <= 5; i++ {
		if _, _, err := env1.sessions.Append(sessionlog.AppendInput{
			SessionID: createdSess.GetId(),
			CLI:       "codex",
			Type:      "item.completed",
			BlockID:   "blk-" + string(rune('0'+i)),
			BlockKind: sessionlog.BlockText,
			Payload:   map[string]string{"role": "assistant", "content": "msg"},
		}); err != nil {
			t.Fatal(err)
		}
	}

	loadPage1Res := callPipeRPC(t, conn1, "load-1", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: createdSess.GetId(),
		Limit:     2,
	})
	if !loadPage1Res.GetOk() {
		t.Fatalf("load blocks page 1 failed: %+v", loadPage1Res.GetError())
	}
	var page1 clefpb.LoadSessionBlocksResponse
	if err := proto.Unmarshal(loadPage1Res.GetPayload(), &page1); err != nil {
		t.Fatal(err)
	}
	if len(page1.GetBlocks()) != 2 || !page1.GetHasMore() || page1.GetNextBeforeSeq() != 4 || page1.GetLatestSeq() != 5 {
		t.Fatalf("unexpected page 1: blocks=%d hasMore=%v next=%d latest=%d", len(page1.GetBlocks()), page1.GetHasMore(), page1.GetNextBeforeSeq(), page1.GetLatestSeq())
	}

	loadPage2Res := callPipeRPC(t, conn1, "load-2", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: createdSess.GetId(),
		BeforeSeq: page1.GetNextBeforeSeq(),
		Limit:     2,
	})
	var page2 clefpb.LoadSessionBlocksResponse
	if err := proto.Unmarshal(loadPage2Res.GetPayload(), &page2); err != nil {
		t.Fatal(err)
	}
	if len(page2.GetBlocks()) != 2 || !page2.GetHasMore() || page2.GetNextBeforeSeq() != 2 {
		t.Fatalf("unexpected page 2: blocks=%d hasMore=%v next=%d", len(page2.GetBlocks()), page2.GetHasMore(), page2.GetNextBeforeSeq())
	}

	epoch1 := env1.eb.PublicationEpoch()
	helloRaw, err := proto.Marshal(&clefpb.SyncHello{
		Cursors: []*clefpb.SyncCursor{
			{Topic: clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, Epoch: epoch1, LastSeq: 0},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn1, bus.FrameKindSyncHello, helloRaw); err != nil {
		t.Fatal(err)
	}
	sawSessionDelta := false
	sawReplayComplete := false
	for !sawReplayComplete {
		kind, body, err := bus.DecodeFrame(conn1)
		if err != nil {
			t.Fatalf("DecodeFrame replay: %v", err)
		}
		if kind != bus.FrameKindSyncDelta {
			continue
		}
		var delta clefpb.SyncDelta
		if err := proto.Unmarshal(body, &delta); err != nil {
			t.Fatal(err)
		}
		if delta.GetTopic() != clefpb.SyncTopic_SYNC_TOPIC_SESSIONS {
			continue
		}
		switch delta.GetOp() {
		case clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED:
			sawSessionDelta = true
		case clefpb.SyncDeltaOp_SYNC_DELTA_OP_REPLAY_COMPLETE:
			sawReplayComplete = true
		}
	}
	if !sawSessionDelta {
		t.Fatalf("expected replayed SESSION_UPDATED delta before REPLAY_COMPLETE barrier")
	}

	if err := env1.gw.Close(); err != nil {
		t.Fatal(err)
	}

	env2 := newTestGatewayEnv(t, solirHome, userHome)
	epoch2 := env2.eb.PublicationEpoch()
	if epoch2 <= epoch1 {
		t.Fatalf("expected strictly monotonic daemonEpoch across restart: epoch1=%d epoch2=%d", epoch1, epoch2)
	}

	conn2 := dialPipePeer(t, env2.gw, PeerContext{
		Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport: "unix-socket",
	})
	boot2Res := callPipeRPC(t, conn2, "boot-2", clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{})
	if !boot2Res.GetOk() {
		t.Fatalf("bootstrap after restart failed: %+v", boot2Res.GetError())
	}
	var boot2 clefpb.BootstrapResponse
	if err := proto.Unmarshal(boot2Res.GetPayload(), &boot2); err != nil {
		t.Fatal(err)
	}
	if boot2.GetDaemonEpoch() != epoch2 {
		t.Fatalf("expected daemon epoch %d, got %d", epoch2, boot2.GetDaemonEpoch())
	}
	if len(boot2.GetSessions()) != 1 || boot2.GetSessions()[0].GetId() != createdSess.GetId() {
		t.Fatalf("expected restored session %s after restart, got %+v", createdSess.GetId(), boot2.GetSessions())
	}
	if len(boot2.GetInitialBlocks()) != 0 {
		t.Fatalf("expected BootstrapLite with 0 initial_blocks, got %d", len(boot2.GetInitialBlocks()))
	}

	staleHello, err := proto.Marshal(&clefpb.SyncHello{
		Cursors: []*clefpb.SyncCursor{
			{Topic: clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, Epoch: epoch1, LastSeq: 1},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn2, bus.FrameKindSyncHello, staleHello); err != nil {
		t.Fatal(err)
	}
	for {
		kind, body, err := bus.DecodeFrame(conn2)
		if err != nil {
			t.Fatalf("DecodeFrame stale epoch snapshot: %v", err)
		}
		if kind != bus.FrameKindSyncSnapshot {
			continue
		}
		var snap clefpb.SyncSnapshot
		if err := proto.Unmarshal(body, &snap); err != nil {
			t.Fatal(err)
		}
		if snap.GetEpoch() != epoch2 {
			t.Fatalf("expected snapshot at fresh epoch %d, got %d", epoch2, snap.GetEpoch())
		}
		break
	}

	gapHello, err := proto.Marshal(&clefpb.SyncHello{
		Cursors: []*clefpb.SyncCursor{
			{Topic: clefpb.SyncTopic_SYNC_TOPIC_DIFFS, Epoch: epoch2, LastSeq: 99},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn2, bus.FrameKindSyncHello, gapHello); err != nil {
		t.Fatal(err)
	}
	for {
		kind, body, err := bus.DecodeFrame(conn2)
		if err != nil {
			t.Fatalf("DecodeFrame forward gap snapshot: %v", err)
		}
		if kind != bus.FrameKindSyncSnapshot {
			continue
		}
		var snap clefpb.SyncSnapshot
		if err := proto.Unmarshal(body, &snap); err != nil {
			t.Fatal(err)
		}
		if snap.GetTopic() != clefpb.SyncTopic_SYNC_TOPIC_DIFFS || snap.GetEpoch() != epoch2 || snap.GetSeq() != 0 {
			t.Fatalf("expected DIFFS snapshot at (epoch=%d, seq=0), got topic=%v epoch=%d seq=%d", epoch2, snap.GetTopic(), snap.GetEpoch(), snap.GetSeq())
		}
		break
	}
}

func TestUploadAttachmentContentAddressedAndScopeValidated(t *testing.T) {
	env := newTestGatewayEnv(t, t.TempDir(), t.TempDir())
	localConn := dialPipePeer(t, env.gw, PeerContext{
		Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport: "unix-socket",
	})

	owner, err := env.gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{})
	if err != nil {
		t.Fatal(err)
	}
	sid := owner.GetId()
	upRes := callPipeRPC(t, localConn, "up-1", clefpb.ClefOp_CLEF_OP_SESSION_UPLOAD_ATTACHMENT, &clefpb.UploadAttachmentRequest{
		SessionId: sid,
		Filename:  "notes.txt",
		Content:   []byte("hello content-addressed attachment"),
	})
	if !upRes.GetOk() {
		t.Fatalf("upload attachment failed: %+v", upRes.GetError())
	}
	var up clefpb.UploadAttachmentResponse
	if err := proto.Unmarshal(upRes.GetPayload(), &up); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(up.GetPath(), "solir://attachments/"+sid+"/") || len(up.GetSha256()) != 64 {
		t.Fatalf("expected canonical solir://attachments URI and sha256, got %+v", &up)
	}
	if strings.Contains(up.GetPath(), env.solirHome) {
		t.Fatalf("raw host filesystem path leaked in upload response: %q", up.GetPath())
	}

	oversized := make([]byte, maxAttachmentUploadBytes+1)
	overRes := callPipeRPC(t, localConn, "up-big", clefpb.ClefOp_CLEF_OP_SESSION_UPLOAD_ATTACHMENT, &clefpb.UploadAttachmentRequest{
		SessionId: sid,
		Filename:  "huge.bin",
		Content:   oversized,
	})
	if overRes.GetOk() {
		t.Fatalf("expected oversized upload to be rejected")
	}

	layout, err := env.policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	staged, err := env.gw.resolveValidatedAttachments(sid, []string{up.GetPath()}, layout)
	if err != nil {
		t.Fatalf("resolveValidatedAttachments failed on valid URI: %v", err)
	}
	if len(staged.paths) != 1 || !strings.HasPrefix(staged.paths[0], layout.Root) {
		t.Fatalf("expected attachment staged inside SandboxRoot, got %v", staged)
	}
	if _, err := env.gw.resolveValidatedAttachments(sid, []string{"/etc/passwd"}, layout); err == nil {
		t.Fatalf("expected ungranted host path /etc/passwd to be rejected")
	}

	sysPrompt, _, envAdd, _ := env.gw.resolveMountedRunContext([]string{"verify-solir"}, []string{"docs-mcp"}, nil)
	if envAdd["SOLIR_MOUNTED_SKILLS"] != "verify-solir" || envAdd["SOLIR_MOUNTED_MCPS"] != "docs-mcp" {
		t.Fatalf("expected mounted skills/mcps wired into env, got %+v", envAdd)
	}
	if !strings.Contains(sysPrompt, "verify-solir") {
		t.Fatalf("expected mounted skill wired into run system prompt, got %q", sysPrompt)
	}
}

func TestBlobChunkIsAddressedToTheFetchingRequest(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{})
	if err != nil {
		t.Fatal(err)
	}
	digest, _, err := g.cfg.Sessions.StoreAttachment(sess.GetId(), []byte("data"))
	if err != nil {
		t.Fatal(err)
	}
	conn := dialPipePeer(t, g, PeerContext{Transport: "unix-socket"})
	payload, err := proto.Marshal(&clefpb.BlobFetchRequest{SessionId: sess.GetId(), Sha256: digest})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := proto.Marshal(&clefpb.RpcRequest{ReqId: "fetch-owner", Op: clefpb.ClefOp_CLEF_OP_BLOB_FETCH, Payload: payload})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn, bus.FrameKindRPCReq, raw); err != nil {
		t.Fatal(err)
	}
	kind, chunk, err := bus.DecodeFrame(conn)
	if err != nil || kind != bus.FrameKindBlobChunk {
		t.Fatalf("expected a binary chunk, got %v: %v", kind, err)
	}
	id, data, err := bus.DecodeBinaryChunk(chunk)
	if err != nil || id != "fetch-owner" || string(data) != "data" {
		t.Fatalf("wrong chunk %q: %v", id, err)
	}
	kind, body, err := bus.DecodeFrame(conn)
	if err != nil || kind != bus.FrameKindRPCRes {
		t.Fatalf("expected a receipt, got %v: %v", kind, err)
	}
	var response clefpb.RpcResponse
	if err := proto.Unmarshal(body, &response); err != nil || !response.GetOk() || response.GetReqId() != id {
		t.Fatalf("wrong receipt for %s: %v", id, err)
	}
}

func TestDSHManagedRoute(t *testing.T) {
	g := newTestGatewayEnv(t, t.TempDir(), t.TempDir()).gw
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	const secret = "test-managed-route-secret"
	provider := &maas.MaasProvider{
		ID: "gateway", Enabled: true,
		RootURL: "https://gateway.example", V1URL: "https://gateway.example/v1",
		Models:         []maas.MaasModel{{ID: "other"}, {ID: "flash"}, {ID: "pro"}},
		CLIAssignments: map[string][]string{"dsh": {"flash", "pro"}},
	}
	g.ApplyHostSecrets(map[string]string{MaasSecretKey(provider.ID): secret}, nil)
	g.maasRouting["dsh"] = maas.CLIRoutingConfig{Mode: "maas", ProviderID: provider.ID, DefaultModel: "pro"}
	g.maasProviders[provider.ID] = provider
	runtime := &clefpb.CliRuntimeInfo{}
	g.applyMaasToCLI(runtime, "dsh")
	if !runtime.Enabled || runtime.DefaultModel != "pro" || !slices.Equal(runtime.Models, provider.CLIAssignments["dsh"]) {
		t.Fatal("incorrect managed model menu")
	}
	bind := func(model string) (map[string]string, []string, error) {
		env := map[string]string{"DEEPSEEK_API_KEY": "native"}
		var args []string
		req := &clefpb.SendPromptRequest{ToolId: "dsh", Model: model}
		spec := g.turnBinding(layout, "default", t.TempDir(), req)
		_, err := models.ApplyBinding(spec, env, &args)
		return env, args, err
	}
	env, args, err := bind("auto")
	if err != nil || len(args) != 2 || args[0] != "--patch" {
		t.Fatalf("missing managed patch: %v", err)
	}
	profile := layout.ProfileHome("default")
	if env["DSH_HOME"] != filepath.Join(profile, "maas-homes", provider.ID, "dsh") || env["DEEPSEEK_API_KEY"] != "" || env["SOLIR_MAAS_API_KEY"] != secret {
		t.Fatal("wrong credential scope")
	}
	_, second, err := bind("flash")
	if err != nil || len(second) != 2 || second[1] == args[1] {
		t.Fatalf("managed settings shared across runs: %v", err)
	}
	data, err := os.ReadFile(args[1])
	patch := string(data)
	if err != nil || strings.Contains(patch, "other") || strings.Contains(patch, secret) || !strings.Contains(patch, "- id: acp\n") || strings.Count(patch, `model: "pro"`) != 2 {
		t.Fatalf("wrong model patch: %v", err)
	}
	assertDSHProfileBinding(t, env, profile)
	if _, _, err := bind("other"); err == nil {
		t.Error("unassigned model accepted")
	}
	provider.CLIAssignments["dsh"] = []string{"stale"}
	if _, _, err := bind("auto"); err == nil {
		t.Error("missing model silently synthesized")
	}
	provider.CLIAssignments = nil
	if _, _, err := bind("auto"); err == nil {
		t.Error("empty assignment exposed the complete catalog")
	}
	provider.Enabled = false
	g.applyMaasToCLI(runtime, "dsh")
	if runtime.Enabled || len(runtime.Models) != 0 || runtime.DefaultModel != "" {
		t.Fatal("disabled provider offered models")
	}
	if _, _, err := bind("auto"); err == nil {
		t.Error("disabled provider silently used the native account")
	}
}

func assertDSHProfileBinding(t *testing.T, env map[string]string, profile string) {
	t.Helper()
	turn := adapters.TurnRequest{ToolID: "dsh", Env: env}
	accountFor := func() string {
		return models.Continuation(&turn, sessionlog.ThreadHistory{}, profile, "", false).Account
	}
	account := accountFor()
	native := filepath.Join(profile, ".dsh")
	if err := os.MkdirAll(native, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(native, ".credentials.yaml"), []byte("native"), 0o600); err != nil {
		t.Fatal(err)
	}
	if accountFor() != account {
		t.Error("native login invalidated a managed conversation")
	}
	env["SOLIR_MAAS_API_KEY"] = "rotated"
	if accountFor() == account {
		t.Error("managed credential change retained an earlier conversation")
	}
}
