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

func (s *stubCodexStreamAdapter) Name() string { return "stub_codex_stream" }

func (s *stubCodexStreamAdapter) SupportsTool(toolID string) bool {
	return strings.EqualFold(strings.TrimSpace(toolID), "codex")
}

func (s *stubCodexStreamAdapter) RunTurn(ctx context.Context, req adapters.TurnRequest, sink adapters.EventSink) (adapters.TurnResult, error) {
	s.mu.Lock()
	s.lastReq = req
	s.mu.Unlock()

	sink(adapters.CanonicalEvent{Kind: adapters.EventThinkingDelta, Text: "Checking repo structure"})
	sink(adapters.CanonicalEvent{Kind: adapters.EventTextDelta, Text: "Hello "})
	sink(adapters.CanonicalEvent{Kind: adapters.EventToolCall, BlockID: "call-1", Title: "commandExecution", Text: "git status"})
	sink(adapters.CanonicalEvent{
		Kind:          adapters.EventPlanUpdated,
		PlanObjective: "Verify orchestration",
		PlanSteps:     []adapters.PlanStepEvent{{ID: "1", Title: "Inspect", Status: "completed"}},
	})
	sink(adapters.CanonicalEvent{Kind: adapters.EventDiff, Title: "workspace", Text: "+ok\n"})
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
	sink(adapters.CanonicalEvent{Kind: adapters.EventTextDelta, Text: finalChunk})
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

func (s *stubCodexStreamAdapter) Close() error { return nil }

type codexStreamCapture struct {
	mu             sync.Mutex
	sawDelta       bool
	sawThinking    bool
	sawToolCall    bool
	sawDiff        bool
	sawPlan        bool
	completedEvent *clefpb.TurnEvent
}

func (c *codexStreamCapture) consumeDelta(delta *clefpb.SyncDelta) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	switch delta.GetOp() {
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA:
		c.sawDelta = true
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED:
		c.recordBlock(delta.GetPayload())
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED:
		var tev clefpb.TurnEvent
		if proto.Unmarshal(delta.GetPayload(), &tev) == nil {
			c.completedEvent = &tev
			return true
		}
	}
	return false
}

func (c *codexStreamCapture) recordBlock(raw []byte) {
	var blk clefpb.StreamBlock
	if proto.Unmarshal(raw, &blk) != nil {
		return
	}
	switch blk.GetKind() {
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING:
		c.sawThinking = true
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL:
		c.sawToolCall = true
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF:
		c.sawDiff = true
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE:
		if blk.GetTitle() == "Plan" {
			c.sawPlan = true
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

func setupCodexBinaryAndAuth(t *testing.T, gw *Gateway, writeAuth bool) string {
	t.Helper()
	binDir := t.TempDir()
	fakeBin := filepath.Join(binDir, "codex")
	if err := os.WriteFile(fakeBin, []byte("#!/bin/sh\necho codex-cli 0.177.1\n"), 0o700); err != nil {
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
	gw.Adapters().RegisterAdapter(stub)

	clientConn, cleanup := startPeerPipe(t, gw, PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Test Mac"},
		DevicePubKeyHex: pubHex,
		Transport:       "unix-socket",
	})
	defer cleanup()

	createRes := callTestRPC(t, clientConn, "r-create", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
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

	sendRes := callTestRPC(t, clientConn, "r-send", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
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
		SessionId: sess.GetId(),
		Prompt:    "keep it concise",
	})
	if err != nil {
		t.Fatal(err)
	}
	steerRespMsg, err := gw.opSessionSteer(context.Background(), nil, &clefpb.RpcRequest{
		ReqId:   "r-steer",
		Op:      clefpb.ClefOp_CLEF_OP_SESSION_STEER,
		Payload: steerPayload,
	})
	if err != nil {
		t.Fatalf("opSessionSteer failed: %v", err)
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
	if !capState.sawDelta || !capState.sawThinking || !capState.sawToolCall || !capState.sawDiff || !capState.sawPlan {
		t.Fatalf("missing streamed codex signals: delta=%v think=%v tool=%v diff=%v plan=%v",
			capState.sawDelta, capState.sawThinking, capState.sawToolCall, capState.sawDiff, capState.sawPlan)
	}
	if capState.completedEvent == nil || capState.completedEvent.GetError() != "" {
		t.Fatalf("unexpected turn completed event: %+v", capState.completedEvent)
	}
	if capState.completedEvent.GetUsage() == nil || capState.completedEvent.GetUsage().GetInputTokens() != 120 || capState.completedEvent.GetUsage().GetContextWindow() != 400_000 {
		t.Fatalf("unexpected codex turn usage: %+v", capState.completedEvent.GetUsage())
	}
	if got := gw.sessionLastOutputText(sess.GetId()); got != "Hello world [accept:keep it concise]" {
		t.Fatalf("unexpected final codex output: %q", got)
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
	out, streamed, err := gw.runCodexStructuredTurn(
		context.Background(),
		nil,
		"sess-no-auth",
		"run-no-auth",
		"blk-a-run-no-auth",
		"hello",
		&clefpb.SendPromptRequest{SessionId: "sess-no-auth", ToolId: "codex", Prompt: "hello"},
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
