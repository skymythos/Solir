package clef

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

type stubCodexStreamAdapter struct {
	mu                sync.Mutex
	lastReq           adapters.TurnRequest
	steered           chan string
	approvalDecision  chan string
	approvalRequested chan struct{}
}

func newStubCodexStreamAdapter() *stubCodexStreamAdapter {
	return &stubCodexStreamAdapter{
		steered:           make(chan string, 4),
		approvalDecision:  make(chan string, 4),
		approvalRequested: make(chan struct{}, 1),
	}
}

func (s *stubCodexStreamAdapter) SupportsTool(toolID string) bool {
	return strings.EqualFold(strings.TrimSpace(toolID), "codex")
}

func (s *stubCodexStreamAdapter) RunTurn(ctx context.Context, req adapters.TurnRequest, sink adapters.EventSink) (adapters.TurnResult, error) {
	s.mu.Lock()
	s.lastReq = req
	s.mu.Unlock()

	sink(adapters.CanonicalEvent{Kind: adapters.EventThinkingDelta, BlockID: "rs-1", Text: "Checking repo structure"})
	sink(adapters.CanonicalEvent{Kind: adapters.EventTextDelta, BlockID: "msg-1", Phase: "commentary", Text: "Inspecting workspace. "})
	sink(adapters.CanonicalEvent{Kind: adapters.EventToolCall, BlockID: "call-1", Title: "git status", ToolKind: "command", ToolStatus: "running", Command: "git status"})
	sink(adapters.CanonicalEvent{Kind: adapters.EventToolDelta, BlockID: "call-1", Text: "On branch main\n"})
	sink(adapters.CanonicalEvent{
		Kind:        adapters.EventToolCompleted,
		BlockID:     "call-1",
		Title:       "git status",
		ToolKind:    "command",
		ToolStatus:  "completed",
		Command:     "git status",
		ExitCode:    0,
		HasExitCode: true,
		DurationMs:  42,
		Text:        "On branch main\n",
	})
	sink(adapters.CanonicalEvent{
		Kind:          adapters.EventPlanUpdated,
		PlanObjective: "Verify orchestration",
		PlanSteps:     []adapters.PlanStepEvent{{ID: "1", Title: "Inspect", Status: "completed"}},
	})
	sink(adapters.CanonicalEvent{
		Kind:         adapters.EventDiff,
		BlockID:      "diff-1",
		Title:        "Edited app.go",
		FilePath:     "app.go",
		ToolKind:     "edit",
		AddedLines:   2,
		DeletedLines: 1,
		Text:         "-old\n+new1\n+new2\n",
	})
	sink(adapters.CanonicalEvent{
		Kind: adapters.EventApprovalNeeded,
		Approval: &adapters.ApprovalPrompt{
			RequestID:   "req-cmd-1",
			Kind:        "command_execution",
			Target:      "go test ./...",
			ImpactScope: "Run tests in workspace",
		},
	})
	s.approvalRequested <- struct{}{}

	var decision string
	select {
	case decision = <-s.approvalDecision:
	case <-ctx.Done():
		return adapters.TurnResult{}, ctx.Err()
	}

	var steerMsg string
	select {
	case steerMsg = <-s.steered:
	case <-ctx.Done():
		return adapters.TurnResult{}, ctx.Err()
	}

	finalChunk := "world [" + decision + ":" + steerMsg + "]"
	sink(adapters.CanonicalEvent{Kind: adapters.EventTextDelta, BlockID: "msg-2", Phase: "final_answer", Text: finalChunk})
	return adapters.TurnResult{
		Text:            "Hello " + finalChunk,
		Model:           "gpt-5.3-codex",
		InputTokens:     120,
		OutputTokens:    45,
		CacheReadTokens: 30,
		ContextWindow:   400_000,
		Tier:            adapters.TierStructured,
	}, nil
}

func (s *stubCodexStreamAdapter) Steer(_ string, prompt string) error {
	s.steered <- prompt
	return nil
}

func (s *stubCodexStreamAdapter) Interrupt(_ string) error { return nil }

func (s *stubCodexStreamAdapter) RespondApproval(_ string, _ string, decision string) error {
	s.approvalDecision <- decision
	return nil
}

func (s *stubCodexStreamAdapter) RespondUserInput(_ string, _ string, _ map[string][]string) error {
	return nil
}

func (s *stubCodexStreamAdapter) CompactThread(_ context.Context, _ string) error {
	return nil
}

func (s *stubCodexStreamAdapter) HasThread(_ string) bool { return false }

func (s *stubCodexStreamAdapter) DropSession(_ string) {}

func (s *stubCodexStreamAdapter) Close() error { return nil }

type codexStreamCapture struct {
	mu             sync.Mutex
	sawDelta       bool
	sawThinking    bool
	sawToolStarted bool
	sawToolDone    bool
	sawDiff        bool
	sawPlan        bool
	startedOrder   []clefpb.StreamBlockKind
	completedEvent *clefpb.TurnEvent
}

func (c *codexStreamCapture) consumeDelta(delta *clefpb.SyncDelta) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	switch delta.GetOp() {
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA:
		c.sawDelta = true
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED:
		c.recordBlock(delta.GetPayload(), true)
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED:
		c.recordBlock(delta.GetPayload(), false)
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_PLAN_UPDATED:
		var plan clefpb.PlanGoalState
		if proto.Unmarshal(delta.GetPayload(), &plan) == nil && len(plan.GetSteps()) > 0 {
			c.sawPlan = true
		}
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED:
		var tev clefpb.TurnEvent
		if proto.Unmarshal(delta.GetPayload(), &tev) == nil {
			c.completedEvent = &tev
			return true
		}
	}
	return false
}

func (c *codexStreamCapture) recordBlock(raw []byte, started bool) {
	var blk clefpb.StreamBlock
	if proto.Unmarshal(raw, &blk) != nil {
		return
	}
	if started {
		c.startedOrder = append(c.startedOrder, blk.GetKind())
	}
	switch blk.GetKind() {
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING:
		c.sawThinking = true
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL:
		if started && blk.GetStreaming() {
			c.sawToolStarted = true
		}
		if !started && !blk.GetStreaming() && blk.GetMeta().GetHasExitCode() && blk.GetMeta().GetDurationMs() == 42 {
			c.sawToolDone = true
		}
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF:
		if blk.GetMeta().GetAdded() == 2 && blk.GetMeta().GetDeleted() == 1 && blk.GetMeta().GetFilePath() == "app.go" {
			c.sawDiff = true
		}
	}
}

func respondCodexTestApproval(conn net.Conn, frameBody []byte, pubHex string, priv ed25519.PrivateKey) {
	var kReq clefpb.RpcRequest
	if proto.Unmarshal(frameBody, &kReq) != nil || kReq.GetOp() != clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST {
		return
	}
	var apReq clefpb.ApprovalRequest
	if proto.Unmarshal(kReq.GetPayload(), &apReq) != nil {
		return
	}
	msg := auth.ApprovalSignMessage(apReq.GetChallengeHash(), apReq.GetNonce(), "once")
	sig := ed25519.Sign(priv, msg)
	replyBytes, err := proto.Marshal(&clefpb.ApprovalReply{
		ApprovalId:   apReq.GetApprovalId(),
		GrantScope:   clefpb.GrantScope_GRANT_SCOPE_ONCE,
		PublicKeyHex: pubHex,
		SignatureHex: hex.EncodeToString(sig),
		Actor:        "Test Mac",
	})
	if err != nil {
		return
	}
	resBytes, err := proto.Marshal(&clefpb.RpcResponse{
		ReqId:   kReq.GetReqId(),
		Ok:      true,
		Payload: replyBytes,
	})
	if err != nil {
		return
	}
	if err := bus.EncodeFrame(conn, bus.FrameKindRPCRes, resBytes); err != nil {
		return
	}
}

const stubCodexVersion = "0.177.1"

func setupCodexBinaryAndAuth(t *testing.T, gw *Gateway, writeAuth bool) string {
	t.Helper()
	binDir := t.TempDir()
	fakeBin := filepath.Join(binDir, "codex")
	if err := os.WriteFile(fakeBin, []byte("#!/bin/sh\necho codex-cli "+stubCodexVersion+"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := gw.cfg.Tools.SetCustomPath("codex", fakeBin); err != nil {
		t.Fatal(err)
	}
	if !writeAuth {
		return fakeBin
	}
	layout, err := gw.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	authDir := filepath.Join(layout.ProfileHome("default"), ".codex")
	if err := os.MkdirAll(authDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(authDir, "auth.json"), []byte(`{"tokens":{"access_token":"stub"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	return fakeBin
}

func TestCodexStructuredStreamSteerAndApprovalBridge(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	gw := openStageATestGateway(t, solirHome, userHome)
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubHex := hex.EncodeToString(pub)
	setupCodexBinaryAndAuth(t, gw, true)
	stub := newStubCodexStreamAdapter()
	installTestAdapter(t, gw, stub)

	clientConn, cleanup := startPeerPipe(t, gw, PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Test Mac"},
		DevicePubKeyHex: pubHex,
		Transport:       "unix-socket",
	})
	defer cleanup()

	createRes := callPipeRPC(t, clientConn, "r-create", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:  "Codex Live Stream",
		ToolId: "codex",
	})
	if !createRes.GetOk() {
		t.Fatalf("create session failed: %v", createRes.GetError())
	}
	var sess clefpb.Session
	if err := proto.Unmarshal(createRes.GetPayload(), &sess); err != nil {
		t.Fatal(err)
	}

	sendRes := callPipeRPC(t, clientConn, "r-send", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ToolId:    "codex",
		Model:     "gpt-5.3-codex",
		Prompt:    "run verification",
	})
	if !sendRes.GetOk() {
		t.Fatalf("send prompt failed: %v", sendRes.GetError())
	}

	capState := &codexStreamCapture{}
	turnDone := make(chan struct{})
	go func() {
		defer close(turnDone)
		for {
			kind, frameBody, decErr := bus.DecodeFrame(clientConn)
			if decErr != nil {
				return
			}
			if kind == bus.FrameKindRPCReq {
				respondCodexTestApproval(clientConn, frameBody, pubHex, priv)
				continue
			}
			if kind != bus.FrameKindSyncDelta {
				continue
			}
			var delta clefpb.SyncDelta
			if proto.Unmarshal(frameBody, &delta) == nil && capState.consumeDelta(&delta) {
				return
			}
		}
	}()

	select {
	case <-stub.approvalRequested:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for codex approval request")
	}

	steerPayload, err := proto.Marshal(&clefpb.SessionSteerRequest{
		ExpectedRunId: gw.runSnapshot(sess.Id).GetRunId(),
		SessionId:     sess.GetId(),
		Prompt:        "keep it concise",
	})
	if err != nil {
		t.Fatal(err)
	}
	steerRespMsg, err := gw.opSessionSteer(context.Background(), &peerConn{peer: PeerContext{Transport: "unix-socket"}}, &clefpb.RpcRequest{
		IdempotencyKey: "test-steer",
		ReqId:          "r-steer",
		Op:             clefpb.ClefOp_CLEF_OP_SESSION_STEER,
		Payload:        steerPayload,
	})
	if err != nil {
		t.Fatalf("opSessionSteer failed: %v", err)
	}
	if ev, ok := gw.cfg.Sessions.RecordedEvent(sess.Id, "queue-test-steer"); !ok || ev.BlockID != "blk-steer-test-steer" || len(gw.orch.ListQueue(sess.Id)) != 0 {
		t.Fatal("missing steer receipt")
	}
	steerResp := steerRespMsg.(*clefpb.SessionSteerResponse)
	if !steerResp.GetDelivered() || steerResp.GetQueuedInstead() {
		t.Fatalf("expected live steer delivery to active codex turn, got %+v", steerResp)
	}

	select {
	case <-turnDone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for codex turn completion")
	}

	capState.mu.Lock()
	defer capState.mu.Unlock()
	if !capState.sawDelta || !capState.sawThinking || !capState.sawToolStarted || !capState.sawToolDone || !capState.sawDiff || !capState.sawPlan {
		t.Fatalf("missing streamed codex signals: delta=%v think=%v toolStart=%v toolDone=%v diff=%v plan=%v",
			capState.sawDelta, capState.sawThinking, capState.sawToolStarted, capState.sawToolDone, capState.sawDiff, capState.sawPlan)
	}
	if len(capState.startedOrder) < 4 ||
		capState.startedOrder[0] != clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING ||
		capState.startedOrder[1] != clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT ||
		capState.startedOrder[2] != clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL ||
		capState.startedOrder[3] != clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT {
		t.Fatalf("expected chronological block start order [thinking, commentary text, tool, final text], got %v", capState.startedOrder)
	}
	if capState.completedEvent == nil || capState.completedEvent.GetError() != "" || capState.completedEvent.GetDurationMs() <= 0 {
		t.Fatalf("unexpected turn completed event: %+v", capState.completedEvent)
	}
	if capState.completedEvent.GetUsage() == nil || capState.completedEvent.GetUsage().GetInputTokens() != 120 || capState.completedEvent.GetUsage().GetContextWindow() != 400_000 {
		t.Fatalf("unexpected codex turn usage: %+v", capState.completedEvent.GetUsage())
	}
	if got := gw.lastSessionOutput(sess.GetId()); got != "Hello world [accept:keep it concise]" {
		t.Fatalf("unexpected final codex output: %q", got)
	}

	loadRes := callPipeRPC(t, clientConn, "r-load", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: sess.GetId(),
		Limit:     50,
	})
	if !loadRes.GetOk() {
		t.Fatalf("load blocks failed: %v", loadRes.GetError())
	}
	var loaded clefpb.LoadSessionBlocksResponse
	if err := proto.Unmarshal(loadRes.GetPayload(), &loaded); err != nil {
		t.Fatal(err)
	}
	var sawPersistedTool, sawPersistedDiff, sawPersistedFinal bool
	for _, blk := range loaded.GetBlocks() {
		if blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL &&
			blk.GetMeta().GetCommand() == "git status" &&
			blk.GetMeta().GetHasExitCode() &&
			blk.GetMeta().GetDurationMs() == 42 {
			sawPersistedTool = true
		}
		if blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF &&
			blk.GetMeta().GetFilePath() == "app.go" &&
			blk.GetMeta().GetAdded() == 2 &&
			blk.GetMeta().GetDeleted() == 1 {
			sawPersistedDiff = true
		}
		if blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT &&
			blk.GetMeta().GetPhase() == "final_answer" &&
			blk.GetMeta().GetTurnId() != "" {
			sawPersistedFinal = true
		}
	}
	if !sawPersistedTool || !sawPersistedDiff || !sawPersistedFinal {
		t.Fatalf("missing persisted structured metadata after reload: tool=%v diff=%v final=%v",
			sawPersistedTool, sawPersistedDiff, sawPersistedFinal)
	}
}

func TestCodexStructuredTurnFailsClosedWithoutSandboxAuth(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	gw := openStageATestGateway(t, solirHome, userHome)
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	setupCodexBinaryAndAuth(t, gw, false)
	session, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "codex"})
	if err != nil || session.GetId() == "" {
		t.Fatalf("create unauthenticated Codex session: %v", err)
	}
	out, streamed, err := gw.runStructuredTurn(
		t.Context(),
		nil,
		"run-no-auth",
		"blk-a-run-no-auth",
		&clefpb.SendPromptRequest{SessionId: session.GetId(), ToolId: "codex", Prompt: "hello"},
	)
	if err == nil {
		t.Fatal("expected authentication required error when sandbox auth.json is absent")
	}
	if streamed {
		t.Fatal("expected streamed=false when failing pre-flight auth check")
	}
	if !strings.Contains(out.Text, "import host Codex auth") {
		t.Fatalf("expected actionable auth guidance, got %q", out.Text)
	}
}

func TestStreamTextKeepsSeparateSegmentsAcrossTools(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if err := gw.Close(); err != nil {
			t.Error(err)
		}
	}()
	b := newStructuredStreamBridge(gw, t.Context(), nil, "sess-segments", "proj-1", "run-segments", "claude", "auto", "blk-a-segments")
	b.handleEvent(adapters.CanonicalEvent{Kind: adapters.EventTextDelta, Text: "Starting "})
	b.handleEvent(adapters.CanonicalEvent{Kind: adapters.EventTextDelta, Text: "review."})
	b.handleEvent(adapters.CanonicalEvent{Kind: adapters.EventToolCall, BlockID: "read", ToolKind: "read"})
	b.handleEvent(adapters.CanonicalEvent{Kind: adapters.EventToolCompleted, BlockID: "read", ToolKind: "read", Text: "test"})
	b.handleEvent(adapters.CanonicalEvent{Kind: adapters.EventTextDelta, Text: "Finished."})
	b.finish()
	events, err := gw.cfg.Sessions.Replay("sess-segments", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 3 || events[0].BlockID == events[2].BlockID || !strings.Contains(string(events[0].Payload), "Starting review.") || !strings.Contains(string(events[2].Payload), "final_answer") {
		t.Fatalf("unexpected segments: %+v", events)
	}
}

func TestStructuredStreamBridgeDeduplicatesErrorNotices(t *testing.T) {
	solirHome := t.TempDir()
	gw := openStageATestGateway(t, solirHome, t.TempDir())
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	bridge := newStructuredStreamBridge(gw, context.Background(), nil, "sess-err", "proj-1", "run-err", "codex", "auto", "blk-a-run-err")
	bridge.handleEvent(adapters.CanonicalEvent{Kind: adapters.EventError, ErrMsg: "model rejected"})
	bridge.handleEvent(adapters.CanonicalEvent{Kind: adapters.EventError, ErrMsg: "model rejected"})
	bridge.finish()

	if !bridge.didEmitError() {
		t.Fatal("expected didEmitError=true")
	}
	events, err := gw.cfg.Sessions.Replay("sess-err", 0)
	if err != nil {
		t.Fatal(err)
	}
	errNotices := 0
	for _, ev := range events {
		if ev.BlockKind == sessionlog.BlockNotice && strings.Contains(string(ev.Payload), "model rejected") {
			errNotices++
		}
	}
	if errNotices != 1 {
		t.Fatalf("expected exactly 1 deduplicated error notice, got %d", errNotices)
	}
}

func installTestAdapter(t *testing.T, gw *Gateway, adapter adapters.StructuredAdapter) {
	t.Helper()
	if err := gw.adapters.Close(); err != nil {
		t.Fatal(err)
	}
	gw.adapters = adapters.NewRouter(gw.cfg.Driver, adapter)
}

func (*stubCodexStreamAdapter) Capabilities() adapters.Capabilities {
	return adapters.NewCodexAppServerAdapter(nil).Capabilities()
}
