package clef

import (
	"context"
	"net"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func openStageATestGateway(t *testing.T, solirHome, userHome string) *Gateway {
	t.Helper()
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
		Bus:       bus.NewEventBus(64),
		Sessions:  sessStore,
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}
	return gw
}

func startPeerPipe(t *testing.T, gw *Gateway, peer PeerContext) (net.Conn, func()) {
	t.Helper()
	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = gw.ServeStream(ctx, serverPipe, peer)
	}()
	cleanup := func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-done
	}
	return clientPipe, cleanup
}

func callTestRPC(t *testing.T, conn net.Conn, reqID string, op clefpb.ClefOp, body proto.Message) *clefpb.RpcResponse {
	t.Helper()
	var payload []byte
	if body != nil {
		var err error
		payload, err = proto.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	rawReq, err := proto.Marshal(&clefpb.RpcRequest{ReqId: reqID, Op: op, Payload: payload})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn, bus.FrameKindRPCReq, rawReq); err != nil {
		t.Fatalf("encode %s: %v", op.String(), err)
	}
	for {
		kind, frameBody, err := bus.DecodeFrame(conn)
		if err != nil {
			t.Fatalf("decode %s: %v", op.String(), err)
		}
		if kind != bus.FrameKindRPCRes {
			continue
		}
		var res clefpb.RpcResponse
		if err := proto.Unmarshal(frameBody, &res); err != nil {
			t.Fatal(err)
		}
		if res.GetReqId() == reqID {
			return &res
		}
	}
}

func TestStageAPinQueueSteerDrainAndTurnFork(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	gw := openStageATestGateway(t, solirHome, userHome)

	executedCh := make(chan string, 4)
	gw.toolExecHook = func(_ context.Context, _, _, _, prompt string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		executedCh <- prompt
		return parsedCLIOutput{Text: "echo:" + prompt}, nil
	}

	localPeer := PeerContext{Principal: auth.Principal{Kind: "local", Name: "Mac Host"}, Transport: "unix-socket"}
	conn, stop := startPeerPipe(t, gw, localPeer)

	createRes := callTestRPC(t, conn, "r-create", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:  "Orchestrator Thread",
		ToolId: "claude",
	})
	if !createRes.GetOk() {
		t.Fatalf("create failed: %+v", createRes.GetError())
	}
	var sess clefpb.Session
	if err := proto.Unmarshal(createRes.GetPayload(), &sess); err != nil {
		t.Fatal(err)
	}

	pinRes := callTestRPC(t, conn, "r-pin", clefpb.ClefOp_CLEF_OP_SESSION_SET_PINNED, &clefpb.SetSessionPinnedRequest{
		SessionId: sess.GetId(),
		Pinned:    true,
	})
	if !pinRes.GetOk() {
		t.Fatalf("pin failed: %+v", pinRes.GetError())
	}
	var pinnedSess clefpb.Session
	if err := proto.Unmarshal(pinRes.GetPayload(), &pinnedSess); err != nil || !pinnedSess.GetPinned() {
		t.Fatalf("expected pinned=true, got %+v err=%v", &pinnedSess, err)
	}

	steerRes := callTestRPC(t, conn, "r-steer", clefpb.ClefOp_CLEF_OP_SESSION_STEER, &clefpb.SessionSteerRequest{
		SessionId: sess.GetId(),
		Prompt:    "follow-up-from-steer",
	})
	if !steerRes.GetOk() {
		t.Fatalf("steer failed: %+v", steerRes.GetError())
	}
	var steerOut clefpb.SessionSteerResponse
	if err := proto.Unmarshal(steerRes.GetPayload(), &steerOut); err != nil {
		t.Fatal(err)
	}
	if !steerOut.GetQueuedInstead() || steerOut.GetQueueItemId() == "" {
		t.Fatalf("expected steer while idle to queue, got %+v", &steerOut)
	}

	upRes := callTestRPC(t, conn, "r-enq", clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, &clefpb.SessionQueueUpsertRequest{
		SessionId: sess.GetId(),
		Mutation:  clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE,
		Prompt:    "second-queued-prompt",
	})
	if !upRes.GetOk() {
		t.Fatalf("enqueue failed: %+v", upRes.GetError())
	}
	var qList clefpb.SessionQueueListResponse
	if err := proto.Unmarshal(upRes.GetPayload(), &qList); err != nil || len(qList.GetItems()) != 2 {
		t.Fatalf("expected 2 queued items, got %d err=%v", len(qList.GetItems()), err)
	}

	reordered := callTestRPC(t, conn, "r-reorder", clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, &clefpb.SessionQueueUpsertRequest{
		SessionId:  sess.GetId(),
		Mutation:   clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_REORDER,
		OrderedIds: []string{qList.GetItems()[1].GetId(), qList.GetItems()[0].GetId()},
	})
	if !reordered.GetOk() {
		t.Fatalf("reorder failed: %+v", reordered.GetError())
	}

	sendRes := callTestRPC(t, conn, "r-send", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ToolId:    "claude",
		Prompt:    "primary-turn",
	})
	if !sendRes.GetOk() {
		t.Fatalf("send failed: %+v", sendRes.GetError())
	}

	gotOrder := make([]string, 0, 3)
	deadline := time.After(3 * time.Second)
	for len(gotOrder) < 3 {
		select {
		case p := <-executedCh:
			gotOrder = append(gotOrder, p)
		case <-deadline:
			t.Fatalf("timed out waiting for auto-drained queued turns, got %v", gotOrder)
		}
	}
	if gotOrder[0] != "primary-turn" || gotOrder[1] != "second-queued-prompt" || gotOrder[2] != "follow-up-from-steer" {
		t.Fatalf("unexpected execution order: %v", gotOrder)
	}

	forkRes := callTestRPC(t, conn, "r-fork", clefpb.ClefOp_CLEF_OP_SESSION_FORK, &clefpb.ForkSessionRequest{
		SessionId:    sess.GetId(),
		UpToSeq:      2,
		WorktreeMode: "current",
	})
	if !forkRes.GetOk() {
		t.Fatalf("fork failed: %+v", forkRes.GetError())
	}
	var forkSess clefpb.Session
	if err := proto.Unmarshal(forkRes.GetPayload(), &forkSess); err != nil {
		t.Fatal(err)
	}
	replayed, err := gw.cfg.Sessions.Replay(forkSess.GetId(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(replayed) != 2 {
		t.Fatalf("expected turn-level fork up_to_seq=2 to copy exactly 2 events, got %d", len(replayed))
	}

	stop()
	if err := gw.Close(); err != nil {
		t.Fatal(err)
	}

	gw2 := openStageATestGateway(t, solirHome, userHome)
	defer func() { _ = gw2.Close() }()
	restored := gw2.sessionSnapshot(sess.GetId())
	if restored == nil || !restored.GetPinned() {
		t.Fatalf("expected pinned session to persist across restart, got %+v", restored)
	}
}

func TestStageADAGTrustLedgerGuardianAndRemoteDenial(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	gw := openStageATestGateway(t, solirHome, userHome)
	defer func() { _ = gw.Close() }()

	localPeer := PeerContext{Principal: auth.Principal{Kind: "local", Name: "Mac Host"}, Transport: "unix-socket"}
	localConn, stopLocal := startPeerPipe(t, gw, localPeer)
	defer stopLocal()

	if _, _, err := gw.Orchestration().RegisterGate("proj-1", "gate-1", "Approve Deploy", "Confirm rollout"); err != nil {
		t.Fatal(err)
	}

	blockedRes := callTestRPC(t, localConn, "dag-1", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH, &clefpb.DagDispatchRequest{
		ProjectId: "proj-1",
		TaskId:    "task-b",
		Title:     "Task B",
		DependsOn: []string{"task-a"},
		GateId:    "gate-1",
	})
	if !blockedRes.GetOk() {
		t.Fatalf("dag dispatch rpc error: %+v", blockedRes.GetError())
	}
	var blockedOut clefpb.DagDispatchResponse
	if err := proto.Unmarshal(blockedRes.GetPayload(), &blockedOut); err != nil {
		t.Fatal(err)
	}
	if !blockedOut.GetRefused() || !strings.HasPrefix(blockedOut.GetRefusalReason(), "dependency_incomplete:") {
		t.Fatalf("expected dependency refusal, got %+v", &blockedOut)
	}

	resA := callTestRPC(t, localConn, "dag-a", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH, &clefpb.DagDispatchRequest{
		ProjectId: "proj-1",
		TaskId:    "task-a",
		Title:     "Task A",
	})
	if !resA.GetOk() {
		t.Fatalf("task-a dispatch failed: %+v", resA.GetError())
	}
	if _, _, err := gw.Orchestration().CompleteTask("proj-1", "task-a", 0, "abc123sha256"); err != nil {
		t.Fatal(err)
	}

	gateBlocked := callTestRPC(t, localConn, "dag-b-gate", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH, &clefpb.DagDispatchRequest{
		ProjectId: "proj-1",
		TaskId:    "task-b",
		Title:     "Task B",
		DependsOn: []string{"task-a"},
		GateId:    "gate-1",
	})
	var gateBlockedOut clefpb.DagDispatchResponse
	if err := proto.Unmarshal(gateBlocked.GetPayload(), &gateBlockedOut); err != nil || !gateBlockedOut.GetRefused() {
		t.Fatalf("expected unresolved gate refusal, got %+v err=%v", &gateBlockedOut, err)
	}

	resolveRes := callTestRPC(t, localConn, "gate-res", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_RESOLVE, &clefpb.DagGateResolveRequest{
		ProjectId: "proj-1",
		GateId:    "gate-1",
		Approved:  true,
	})
	if !resolveRes.GetOk() {
		t.Fatalf("gate resolve failed: %+v", resolveRes.GetError())
	}

	allowedB := callTestRPC(t, localConn, "dag-b-ok", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH, &clefpb.DagDispatchRequest{
		ProjectId: "proj-1",
		TaskId:    "task-b",
		Title:     "Task B",
		DependsOn: []string{"task-a"},
		GateId:    "gate-1",
	})
	var allowedBOut clefpb.DagDispatchResponse
	if err := proto.Unmarshal(allowedB.GetPayload(), &allowedBOut); err != nil || allowedBOut.GetRefused() {
		t.Fatalf("expected task-b allowed after dep+gate, got %+v err=%v", &allowedBOut, err)
	}

	trustSet := callTestRPC(t, localConn, "trust-set", clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_SET, &clefpb.TrustLedgerSetRequest{
		Id:            "hook-pre-tool",
		Kind:          clefpb.TrustEntryKind_TRUST_ENTRY_KIND_LIFECYCLE_HOOK,
		SubjectPath:   "solir.yaml",
		ContentSha256: auth.ComputeContentSHA256([]byte("echo ok")),
		Trusted:       true,
		Capabilities:  []string{"workspace_read"},
	})
	if !trustSet.GetOk() {
		t.Fatalf("trust set failed: %+v", trustSet.GetError())
	}
	trustList := callTestRPC(t, localConn, "trust-list", clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_LIST, nil)
	var listOut clefpb.TrustLedgerListResponse
	if err := proto.Unmarshal(trustList.GetPayload(), &listOut); err != nil || len(listOut.GetEntries()) != 1 {
		t.Fatalf("expected 1 trust ledger entry, got %+v err=%v", &listOut, err)
	}

	polRes := callTestRPC(t, localConn, "guard-pol", clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY, &clefpb.GuardianPolicy{
		Enabled:                     true,
		AllowLowRiskWorkspaceReads:  true,
		AllowLowRiskWorkspaceWrites: false,
	})
	if !polRes.GetOk() {
		t.Fatalf("guardian set policy failed: %+v", polRes.GetError())
	}
	receipt, err := gw.Guardian().Evaluate(auth.GuardianActionInput{
		SessionID:      "sess-x",
		ActionKind:     "network_egress",
		TargetResource: "example.com",
		Transport:      "unix-socket",
	})
	if err != nil {
		t.Fatal(err)
	}
	if receipt.Decision != auth.GuardianEscalateHuman {
		t.Fatalf("expected redline escalation, got %s", receipt.Decision)
	}
	overrideRes := callTestRPC(t, localConn, "guard-ovr", clefpb.ClefOp_CLEF_OP_GUARDIAN_OVERRIDE, &clefpb.GuardianOverrideRequest{
		ReceiptId: receipt.ReceiptID,
		Comment:   "verified locally",
	})
	if !overrideRes.GetOk() {
		t.Fatalf("guardian override failed: %+v", overrideRes.GetError())
	}

	auditRes := callTestRPC(t, localConn, "audit-list", clefpb.ClefOp_CLEF_OP_AUDIT_RECEIPTS_LIST, &clefpb.AuditReceiptsListRequest{
		Limit: 10,
	})
	var auditOut clefpb.AuditReceiptsListResponse
	if err := proto.Unmarshal(auditRes.GetPayload(), &auditOut); err != nil || len(auditOut.GetReceipts()) < 2 {
		t.Fatalf("expected >=2 audit receipts, got %+v err=%v", &auditOut, err)
	}

	remotePeer := PeerContext{
		Principal:       auth.Principal{Kind: "paired", Name: "Paired iPhone"},
		DevicePubKeyHex: strings.Repeat("c", 64),
		Transport:       "iroh-p2p",
	}
	remoteConn, stopRemote := startPeerPipe(t, gw, remotePeer)
	defer stopRemote()
	for idx, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH,
		clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_RESOLVE,
		clefpb.ClefOp_CLEF_OP_TRUST_LEDGER_SET,
		clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY,
		clefpb.ClefOp_CLEF_OP_GUARDIAN_OVERRIDE,
	} {
		denied := callTestRPC(t, remoteConn, "rem-"+string(rune('a'+idx)), op, nil)
		if denied.GetOk() || denied.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected remote mobile DENIED on %s, got %+v", op.String(), denied)
		}
	}
}
