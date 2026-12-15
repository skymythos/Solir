package clef

import (
	"context"
	"net"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func TestEveryClefOpHasExplicitTrustTier(t *testing.T) {
	for raw, name := range clefpb.ClefOp_name {
		op := clefpb.ClefOp(raw)
		if op == clefpb.ClefOp_CLEF_OP_UNSPECIFIED {
			continue
		}
		if _, ok := OpTrustTierFor(op); !ok {
			t.Fatalf("ClefOp %s (%d) is missing an explicit entry in opTrustTiers", name, raw)
		}
	}
}

func TestAuthorizeOpEnforcesTwoTierNativeMatrix(t *testing.T) {
	unknownPeer := PeerContext{Transport: "unknown"}
	mobilePeer := PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: strings.Repeat("a", 64)}
	unpairedMobile := PeerContext{Transport: "iroh-p2p"}
	udsPeer := PeerContext{Transport: "unix-socket"}

	// Unknown op fails closed with UNIMPLEMENTED / UNSUPPORTED_OP
	if code, reason, i18nKey, ok := AuthorizeOp(udsPeer, clefpb.ClefOp_CLEF_OP_UNSPECIFIED); ok ||
		code != clefpb.StatusCode_STATUS_CODE_UNIMPLEMENTED ||
		reason != "UNSUPPORTED_OP" ||
		i18nKey != "err.unsupported_op" {
		t.Fatalf("expected UNIMPLEMENTED/UNSUPPORTED_OP for unknown op, got ok=%v code=%v reason=%q i18n=%q", ok, code, reason, i18nKey)
	}

	// Tier 1: PairedDevice fails closed on unknown/unpaired transports, allows paired mobile and local IPC
	if code, reason, i18nKey, ok := AuthorizeOp(unknownPeer, clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP); ok ||
		code != clefpb.StatusCode_STATUS_CODE_UNAUTHENTICATED ||
		reason != "ERR_PAIRED_DEVICE_REQUIRED" ||
		i18nKey != "err.paired_device_required" {
		t.Fatalf("expected UNAUTHENTICATED/ERR_PAIRED_DEVICE_REQUIRED for unknown transport on bootstrap, got ok=%v code=%v reason=%q i18n=%q", ok, code, reason, i18nKey)
	}
	if code, reason, i18nKey, ok := AuthorizeOp(unpairedMobile, clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE); ok ||
		code != clefpb.StatusCode_STATUS_CODE_UNAUTHENTICATED ||
		reason != "ERR_PAIRED_DEVICE_REQUIRED" ||
		i18nKey != "err.paired_device_required" {
		t.Fatalf("expected UNAUTHENTICATED/ERR_PAIRED_DEVICE_REQUIRED for unpaired mobile, got ok=%v code=%v reason=%q i18n=%q", ok, code, reason, i18nKey)
	}
	if code, _, _, ok := AuthorizeOp(mobilePeer, clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
		t.Fatalf("expected paired mobile to be allowed on TrustPairedDevice bootstrap, got ok=%v code=%v", ok, code)
	}
	if code, _, _, ok := AuthorizeOp(mobilePeer, clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
		t.Fatalf("expected paired mobile to be allowed on TrustPairedDevice write, got ok=%v code=%v", ok, code)
	}
	if code, _, _, ok := AuthorizeOp(unpairedMobile, clefpb.ClefOp_CLEF_OP_SESSION_A2UI_ACTION); ok || code != clefpb.StatusCode_STATUS_CODE_UNAUTHENTICATED {
		t.Fatalf("expected unpaired mobile to be denied on SESSION_A2UI_ACTION, got ok=%v code=%v", ok, code)
	}
	if code, _, _, ok := AuthorizeOp(mobilePeer, clefpb.ClefOp_CLEF_OP_SESSION_A2UI_ACTION); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
		t.Fatalf("expected paired mobile to be allowed on SESSION_A2UI_ACTION, got ok=%v code=%v", ok, code)
	}
	if code, _, _, ok := AuthorizeOp(udsPeer, clefpb.ClefOp_CLEF_OP_SESSION_A2UI_ACTION); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
		t.Fatalf("expected unix-socket to be allowed on SESSION_A2UI_ACTION, got ok=%v code=%v", ok, code)
	}
	for _, catalogOp := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_SESSION_PURGE_ARCHIVED,
		clefpb.ClefOp_CLEF_OP_SESSION_SEARCH,
		clefpb.ClefOp_CLEF_OP_PROFILES_DELETE,
		clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT,
		clefpb.ClefOp_CLEF_OP_AUTOMATIONS_DELETE,
		clefpb.ClefOp_CLEF_OP_SESSION_TAKEOVER_LOCAL,
	} {
		if code, _, _, ok := AuthorizeOp(unpairedMobile, catalogOp); ok || code != clefpb.StatusCode_STATUS_CODE_UNAUTHENTICATED {
			t.Fatalf("expected unpaired mobile to be denied on %s, got ok=%v code=%v", catalogOp.String(), ok, code)
		}
		if code, _, _, ok := AuthorizeOp(mobilePeer, catalogOp); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
			t.Fatalf("expected paired mobile to be allowed on %s, got ok=%v code=%v", catalogOp.String(), ok, code)
		}
		if code, _, _, ok := AuthorizeOp(udsPeer, catalogOp); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
			t.Fatalf("expected unix-socket to be allowed on %s, got ok=%v code=%v", catalogOp.String(), ok, code)
		}
	}

	// Tier 2: LocalHostOnly blocks remote mobile and unknown transports, allows only UDS / Named Pipe
	if code, reason, i18nKey, ok := AuthorizeOp(unknownPeer, clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH); ok ||
		code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
		reason != "ERR_NATIVE_HOST_REQUIRED" ||
		i18nKey != "err.native_host_required" {
		t.Fatalf("expected PERMISSION_DENIED/ERR_NATIVE_HOST_REQUIRED for unknown transport, got ok=%v code=%v reason=%q i18n=%q", ok, code, reason, i18nKey)
	}
	if code, reason, i18nKey, ok := AuthorizeOp(mobilePeer, clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH); ok ||
		code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
		reason != "ERR_NATIVE_HOST_REQUIRED" ||
		i18nKey != "err.native_host_required" {
		t.Fatalf("expected PERMISSION_DENIED/ERR_NATIVE_HOST_REQUIRED for remote mobile, got ok=%v code=%v reason=%q i18n=%q", ok, code, reason, i18nKey)
	}
	if code, _, _, ok := AuthorizeOp(udsPeer, clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
		t.Fatalf("expected unix-socket to be allowed on TrustLocalHostOnly, got ok=%v code=%v", ok, code)
	}
	if code, _, _, ok := AuthorizeOp(mobilePeer, clefpb.ClefOp_CLEF_OP_SANDBOX_SET_COMPUTER_USE); ok || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
		t.Fatalf("expected remote mobile to be denied on SANDBOX_SET_COMPUTER_USE, got ok=%v code=%v", ok, code)
	}
	if code, _, _, ok := AuthorizeOp(udsPeer, clefpb.ClefOp_CLEF_OP_SANDBOX_SET_COMPUTER_USE); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
		t.Fatalf("expected unix-socket to be allowed on SANDBOX_SET_COMPUTER_USE, got ok=%v code=%v", ok, code)
	}
	if code, _, _, ok := AuthorizeOp(mobilePeer, clefpb.ClefOp_CLEF_OP_PTY_LIST); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
		t.Fatalf("expected paired mobile to be allowed on PTY_LIST, got ok=%v code=%v", ok, code)
	}
	if code, _, _, ok := AuthorizeOp(mobilePeer, clefpb.ClefOp_CLEF_OP_WORKTREE_LIST); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
		t.Fatalf("expected paired mobile to be allowed on WORKTREE_LIST, got ok=%v code=%v", ok, code)
	}
	for _, localOnlyOp := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_PTY_SPAWN,
		clefpb.ClefOp_CLEF_OP_PTY_RESIZE,
		clefpb.ClefOp_CLEF_OP_PTY_KILL,
		clefpb.ClefOp_CLEF_OP_BROWSER_ACTION,
		clefpb.ClefOp_CLEF_OP_WORKTREE_CREATE,
		clefpb.ClefOp_CLEF_OP_WORKTREE_DELETE,
		clefpb.ClefOp_CLEF_OP_CONNECTOR_PAIR_EXCHANGE,
		clefpb.ClefOp_CLEF_OP_CONNECTOR_UNPAIR,
		clefpb.ClefOp_CLEF_OP_CONNECTOR_DIRECTORIES_SAVE,
		clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH,
		clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_CREATE,
		clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_RESOLVE,
		clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_SET,
		clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY,
		clefpb.ClefOp_CLEF_OP_GUARDIAN_OVERRIDE,
		clefpb.ClefOp_CLEF_OP_HOOKS_RELOAD,
		clefpb.ClefOp_CLEF_OP_HOOKS_TEST,
		clefpb.ClefOp_CLEF_OP_PLUGINS_INSTALL,
		clefpb.ClefOp_CLEF_OP_PLUGINS_UPDATE,
		clefpb.ClefOp_CLEF_OP_PLUGINS_TOGGLE,
		clefpb.ClefOp_CLEF_OP_PLUGINS_REMOVE,
		clefpb.ClefOp_CLEF_OP_PLUGINS_CONFIGURE,
		clefpb.ClefOp_CLEF_OP_PLUGINS_TEST_CONNECTION,
		clefpb.ClefOp_CLEF_OP_PLUGINS_RECONNECT,
		clefpb.ClefOp_CLEF_OP_PLUGINS_ACTION,
		clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_PREVIEW,
		clefpb.ClefOp_CLEF_OP_CONFIG_IMPORT_APPLY,
		clefpb.ClefOp_CLEF_OP_REMOTE_SSH_UPSERT,
		clefpb.ClefOp_CLEF_OP_REMOTE_SSH_DELETE,
		clefpb.ClefOp_CLEF_OP_REMOTE_SSH_CONNECT,
		clefpb.ClefOp_CLEF_OP_REMOTE_SSH_DISCONNECT,
	} {
		if code, _, _, ok := AuthorizeOp(mobilePeer, localOnlyOp); ok || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected paired mobile to be denied on %s, got ok=%v code=%v", localOnlyOp.String(), ok, code)
		}
		if code, _, _, ok := AuthorizeOp(udsPeer, localOnlyOp); !ok || code != clefpb.StatusCode_STATUS_CODE_OK {
			t.Fatalf("expected unix-socket to be allowed on %s, got ok=%v code=%v", localOnlyOp.String(), ok, code)
		}
	}
}

func TestGatewayRejectsRemoteLocalHostOpsAndSyncsHostSecrets(t *testing.T) {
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
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Auth:      authMgr,
		Trust:     trust,
		Bus:       bus.NewEventBus(16),
		Sessions:  sessStore,
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

	// Verify RAM-only ApplyHostSecrets updates both RuntimeSecrets and SecretScrubber
	gw.ApplyHostSecrets(map[string]string{"ANTHROPIC_API_KEY": "sk-ant-stdin-only-98765"}, nil)
	if got := gw.RuntimeSecrets()["ANTHROPIC_API_KEY"]; got != "sk-ant-stdin-only-98765" {
		t.Fatalf("expected runtime secret stored in RAM, got %q", got)
	}
	if scrubbed := gw.Scrubber().ScrubString("key=sk-ant-stdin-only-98765"); strings.Contains(scrubbed, "sk-ant-stdin-only") {
		t.Fatalf("expected SecretScrubber to mask synced host secret, got %q", scrubbed)
	}
	gw.ApplyHostSecrets(nil, []string{"ANTHROPIC_API_KEY"})
	if _, exists := gw.RuntimeSecrets()["ANTHROPIC_API_KEY"]; exists {
		t.Fatal("expected deleted secret removed from RAM store")
	}

	// Verify paired remote mobile peer (iroh-p2p) is rejected on LocalHostOnly SANDBOX_GRANT_PATH
	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{
			Principal:       auth.Principal{Kind: "paired", Name: "Paired iPhone"},
			DevicePubKeyHex: strings.Repeat("b", 64),
			Transport:       "iroh-p2p",
		})
	}()
	defer func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	}()

	reqBytes, _ := proto.Marshal(&clefpb.RpcRequest{
		ReqId: "remote-denied-1",
		Op:    clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH,
	})
	if err := bus.EncodeFrame(clientPipe, bus.FrameKindRPCReq, reqBytes); err != nil {
		t.Fatalf("EncodeFrame: %v", err)
	}
	kind, body, err := bus.DecodeFrame(clientPipe)
	if err != nil || kind != bus.FrameKindRPCRes {
		t.Fatalf("DecodeFrame failed: kind=%v err=%v", kind, err)
	}
	var rpcRes clefpb.RpcResponse
	if err := proto.Unmarshal(body, &rpcRes); err != nil {
		t.Fatal(err)
	}
	rpcErr := rpcRes.GetError()
	if rpcRes.GetOk() ||
		rpcErr.GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
		rpcErr.GetReason() != "ERR_NATIVE_HOST_REQUIRED" ||
		rpcErr.GetDomain() != DomainClef ||
		rpcErr.GetI18NKey() != "err.native_host_required" {
		t.Fatalf("expected PERMISSION_DENIED/ERR_NATIVE_HOST_REQUIRED over remote iroh-p2p, got %+v", &rpcRes)
	}
}
