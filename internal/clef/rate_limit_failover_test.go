package clef

import (
	"context"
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

type failoverStubAdapter struct {
	mu           sync.Mutex
	calls        []adapters.TurnRequest
	droppedIDs   []string
	activeThread map[string]bool
	failProfiles map[string]*adapters.RateLimitError
}

func newFailoverStubAdapter(failProfiles map[string]*adapters.RateLimitError) *failoverStubAdapter {
	return &failoverStubAdapter{
		activeThread: make(map[string]bool),
		failProfiles: failProfiles,
	}
}

func (s *failoverStubAdapter) Name() string { return "stub_failover_codex" }

func (s *failoverStubAdapter) SupportsTool(toolID string) bool {
	return strings.EqualFold(strings.TrimSpace(toolID), "codex")
}

func (s *failoverStubAdapter) Capabilities(_ string) adapters.AdapterCapabilities {
	return adapters.AdapterCapabilities{
		Streaming:          true,
		NativeThreadResume: true,
	}
}

func (s *failoverStubAdapter) RunTurn(_ context.Context, req adapters.TurnRequest, sink adapters.EventSink) (adapters.TurnResult, error) {
	s.mu.Lock()
	s.calls = append(s.calls, req)
	s.activeThread[req.SessionID] = true
	rlErr := s.failProfiles[req.ExecSpecBase.ProfileID]
	s.mu.Unlock()

	if rlErr != nil {
		sink(adapters.CanonicalEvent{Kind: adapters.EventError, ErrMsg: rlErr.RawMessage})
		return adapters.TurnResult{Tier: adapters.TierStructured}, rlErr
	}
	reply := "recovered-on-" + req.ExecSpecBase.ProfileID
	sink(adapters.CanonicalEvent{
		Kind:    adapters.EventTextDelta,
		BlockID: "msg-ok",
		Phase:   "final_answer",
		Text:    reply,
	})
	return adapters.TurnResult{
		Text:         reply,
		Model:        "gpt-5.3-codex",
		InputTokens:  50,
		OutputTokens: 20,
		Tier:         adapters.TierStructured,
	}, nil
}

func (s *failoverStubAdapter) Steer(_, _ string) error                                   { return nil }
func (s *failoverStubAdapter) Interrupt(_ string) error                                  { return nil }
func (s *failoverStubAdapter) RespondApproval(_, _, _ string) error                      { return nil }
func (s *failoverStubAdapter) RespondUserInput(_, _ string, _ map[string][]string) error { return nil }
func (s *failoverStubAdapter) CompactThread(_ context.Context, _ string) error           { return nil }

func (s *failoverStubAdapter) HasThread(sessionID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.activeThread[sessionID]
}

func (s *failoverStubAdapter) DropSession(sessionID string) {
	s.mu.Lock()
	s.droppedIDs = append(s.droppedIDs, sessionID)
	delete(s.activeThread, sessionID)
	s.mu.Unlock()
}

func (s *failoverStubAdapter) Close() error { return nil }

func (s *failoverStubAdapter) snapshot() ([]adapters.TurnRequest, []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	calls := append([]adapters.TurnRequest(nil), s.calls...)
	drops := append([]string(nil), s.droppedIDs...)
	return calls, drops
}

func writeProfileCodexAuth(t *testing.T, gw *Gateway, profileID string) {
	t.Helper()
	layout, err := gw.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	authDir := filepath.Join(layout.ProfileHome(profileID), ".codex")
	if err := os.MkdirAll(authDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(authDir, "auth.json"), []byte(`{"tokens":{"access_token":"tok-`+profileID+`"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
}

type testFailoverPipeClient struct {
	conn      net.Conn
	writeMu   sync.Mutex
	mu        sync.Mutex
	pending   map[string]chan *clefpb.RpcResponse
	collector *failoverEventCollector
	cleanup   func()
}

func openFailoverPipeClient(t *testing.T, gw *Gateway, peer PeerContext) *testFailoverPipeClient {
	t.Helper()
	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		if err := gw.ServeStream(ctx, serverPipe, peer); err != nil {
			return
		}
	}()

	c := &testFailoverPipeClient{
		conn:    clientPipe,
		pending: make(map[string]chan *clefpb.RpcResponse),
		collector: &failoverEventCollector{
			doneCh: make(chan *clefpb.TurnEvent, 8),
		},
	}
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		for {
			kind, body, err := bus.DecodeFrame(clientPipe)
			if err != nil {
				return
			}
			switch kind {
			case bus.FrameKindRPCRes:
				var res clefpb.RpcResponse
				if proto.Unmarshal(body, &res) == nil {
					c.deliverRPC(&res)
				}
			case bus.FrameKindSyncDelta:
				var delta clefpb.SyncDelta
				if proto.Unmarshal(body, &delta) == nil {
					c.collector.handleDelta(&delta)
				}
			}
		}
	}()

	c.cleanup = func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-readDone
		<-serveDone
	}
	return c
}

func (c *testFailoverPipeClient) deliverRPC(res *clefpb.RpcResponse) {
	c.mu.Lock()
	ch, ok := c.pending[res.GetReqId()]
	if ok {
		delete(c.pending, res.GetReqId())
	}
	c.mu.Unlock()
	if ok {
		ch <- res
	}
}

func (c *testFailoverPipeClient) call(t *testing.T, reqID string, op clefpb.ClefOp, payload proto.Message, out proto.Message) *clefpb.RpcResponse {
	t.Helper()
	var raw []byte
	if payload != nil {
		var err error
		raw, err = proto.Marshal(payload)
		if err != nil {
			t.Fatalf("marshal payload: %v", err)
		}
	}
	reqBytes, err := proto.Marshal(&clefpb.RpcRequest{ReqId: reqID, Op: op, Payload: raw})
	if err != nil {
		t.Fatalf("marshal rpc req: %v", err)
	}
	resCh := make(chan *clefpb.RpcResponse, 1)
	c.mu.Lock()
	c.pending[reqID] = resCh
	c.mu.Unlock()

	c.writeMu.Lock()
	encErr := bus.EncodeFrame(c.conn, bus.FrameKindRPCReq, reqBytes)
	c.writeMu.Unlock()
	if encErr != nil {
		t.Fatalf("EncodeFrame(%s): %v", reqID, encErr)
	}
	select {
	case res := <-resCh:
		if res.GetOk() && out != nil && len(res.GetPayload()) > 0 {
			if err := proto.Unmarshal(res.GetPayload(), out); err != nil {
				t.Fatalf("unmarshal out(%s): %v", reqID, err)
			}
		}
		return res
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for rpc response %s", reqID)
		return nil
	}
}

type failoverEventCollector struct {
	mu          sync.Mutex
	rateLimits  []*clefpb.RateLimitHitNotice
	sessions    []*clefpb.Session
	completions []*clefpb.TurnEvent
	doneCh      chan *clefpb.TurnEvent
}

func (c *failoverEventCollector) handleDelta(delta *clefpb.SyncDelta) {
	switch delta.GetOp() {
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_RATE_LIMIT_HIT:
		var notice clefpb.RateLimitHitNotice
		if proto.Unmarshal(delta.GetPayload(), &notice) == nil {
			c.mu.Lock()
			c.rateLimits = append(c.rateLimits, &notice)
			c.mu.Unlock()
		}
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED:
		var sess clefpb.Session
		if proto.Unmarshal(delta.GetPayload(), &sess) == nil {
			c.mu.Lock()
			c.sessions = append(c.sessions, &sess)
			c.mu.Unlock()
		}
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED:
		var tev clefpb.TurnEvent
		if proto.Unmarshal(delta.GetPayload(), &tev) == nil {
			c.mu.Lock()
			c.completions = append(c.completions, &tev)
			c.mu.Unlock()
			c.doneCh <- &tev
		}
	}
}

func (c *failoverEventCollector) waitCompletion(t *testing.T) *clefpb.TurnEvent {
	t.Helper()
	select {
	case tev := <-c.doneCh:
		return tev
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for turn completion")
		return nil
	}
}

func (c *failoverEventCollector) snapshotRateLimits() []*clefpb.RateLimitHitNotice {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]*clefpb.RateLimitHitNotice(nil), c.rateLimits...)
}

func TestRateLimitOptInAutoSwitchSeamlessRetry(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	gw.registerSandboxProfileHandlers()
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	setupCodexBinaryAndAuth(t, gw, true)
	stub := newFailoverStubAdapter(map[string]*adapters.RateLimitError{
		"default": {
			Provider:   "codex",
			RetryAfter: 90 * time.Second,
			RawMessage: "HTTP 429 usage limit exceeded, retry in 90s",
		},
	})
	gw.adapters.RegisterAdapter(stub)

	localPeer := PeerContext{Principal: auth.Principal{Kind: "local", Name: "Mac"}, Transport: "unix-socket"}
	client := openFailoverPipeClient(t, gw, localPeer)
	defer client.cleanup()

	var sbOut clefpb.SandboxSettings
	res := client.call(t, "upsert-unauth", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_UPSERT, &clefpb.SandboxProfileUpsertRequest{
		Id:       "unauth",
		Name:     "Unauthenticated",
		Priority: 1,
	}, &sbOut)
	if !res.GetOk() {
		t.Fatalf("upsert unauth failed: %+v", res.GetError())
	}

	res = client.call(t, "upsert-work", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_UPSERT, &clefpb.SandboxProfileUpsertRequest{
		Id:        "work",
		Name:      "Work Pro",
		Priority:  2,
		EmailHint: "work@company.test",
	}, &sbOut)
	if !res.GetOk() {
		t.Fatalf("upsert work failed: %+v", res.GetError())
	}
	writeProfileCodexAuth(t, gw, "work")

	res = client.call(t, "set-failover", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_SET_FAILOVER, &clefpb.SandboxProfileSetFailoverRequest{
		ToolId:                 "codex",
		AutoSwitch:             true,
		FailoverProfileIds:     []string{"unauth", "work"},
		DefaultCooldownSeconds: 240,
	}, &sbOut)
	if !res.GetOk() || !sbOut.GetAutoSwitchByTool()["codex"] {
		t.Fatalf("set failover failed: ok=%v err=%+v auto=%v", res.GetOk(), res.GetError(), sbOut.GetAutoSwitchByTool())
	}

	var sess clefpb.Session
	res = client.call(t, "create-sess", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:  "Auto Failover Session",
		ToolId: "codex",
	}, &sess)
	if !res.GetOk() || sess.GetSandboxProfileId() != "default" {
		t.Fatalf("create session failed: ok=%v sess=%+v", res.GetOk(), &sess)
	}

	var sendResp clefpb.SendPromptResponse
	res = client.call(t, "send-1", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ToolId:    "codex",
		Prompt:    "fix failing tests",
	}, &sendResp)
	if !res.GetOk() {
		t.Fatalf("session send failed: %+v", res.GetError())
	}

	doneEv := client.collector.waitCompletion(t)
	if doneEv.GetStatus() != "done" || doneEv.GetError() != "" {
		t.Fatalf("expected auto-switched turn to succeed, got status=%q err=%q", doneEv.GetStatus(), doneEv.GetError())
	}

	calls, drops := stub.snapshot()
	if len(calls) != 2 {
		t.Fatalf("expected 2 adapter attempts (default -> work), got %d", len(calls))
	}
	if calls[0].ExecSpecBase.ProfileID != "default" || calls[1].ExecSpecBase.ProfileID != "work" {
		t.Fatalf("expected profile transition default -> work, got %q -> %q", calls[0].ExecSpecBase.ProfileID, calls[1].ExecSpecBase.ProfileID)
	}
	if calls[0].WorkerIsolationKey == calls[1].WorkerIsolationKey {
		t.Fatalf("expected distinct worker isolation keys across profiles, both were %q", calls[0].WorkerIsolationKey)
	}
	if len(drops) != 1 || drops[0] != sess.GetId() {
		t.Fatalf("expected DropSession(%q) before failover retry, got %v", sess.GetId(), drops)
	}

	notices := client.collector.snapshotRateLimits()
	if len(notices) != 1 {
		t.Fatalf("expected 1 RateLimitHitNotice, got %d", len(notices))
	}
	n := notices[0]
	if !n.GetAutoSwitchEnabled() || !n.GetAutoSwitched() || n.GetExhaustedProfileId() != "default" || n.GetNextCandidateProfileId() != "work" || n.GetResetAtUnix() <= 0 {
		t.Fatalf("unexpected RateLimitHitNotice: %+v", n)
	}

	if updated := gw.sessionSnapshot(sess.GetId()); updated == nil || updated.GetSandboxProfileId() != "work" {
		t.Fatalf("expected session profile persisted as work, got %+v", updated)
	}

	var listResp clefpb.SandboxProfileListResponse
	res = client.call(t, "list-profiles", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_LIST, nil, &listResp)
	if !res.GetOk() || len(listResp.GetProfiles()) != 3 {
		t.Fatalf("profile list unexpected: ok=%v count=%d", res.GetOk(), len(listResp.GetProfiles()))
	}
	var defaultProf, workProf, unauthProf *clefpb.SandboxProfile
	for _, p := range listResp.GetProfiles() {
		switch p.GetId() {
		case "default":
			defaultProf = p
		case "work":
			workProf = p
		case "unauth":
			unauthProf = p
		}
	}
	if defaultProf == nil || defaultProf.GetCooldownUntilUnix() <= 0 || !defaultProf.GetAuthenticatedTools()["codex"] {
		t.Fatalf("unexpected default profile state: %+v", defaultProf)
	}
	if workProf == nil || !workProf.GetAuthenticatedTools()["codex"] {
		t.Fatalf("unexpected work profile state: %+v", workProf)
	}
	if unauthProf == nil || unauthProf.GetAuthenticatedTools()["codex"] {
		t.Fatalf("expected unauth profile to report codex=false: %+v", unauthProf)
	}
}

func TestRateLimitDefaultPauseAndManualSetActiveResume(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	gw.registerSandboxProfileHandlers()
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	setupCodexBinaryAndAuth(t, gw, true)
	stub := newFailoverStubAdapter(map[string]*adapters.RateLimitError{
		"default": {
			Provider:   "codex",
			RetryAfter: 120 * time.Second,
			RawMessage: "You've hit your usage limit. Try again in 2 minutes.",
		},
	})
	gw.adapters.RegisterAdapter(stub)

	localPeer := PeerContext{Principal: auth.Principal{Kind: "local", Name: "Mac"}, Transport: "unix-socket"}
	client := openFailoverPipeClient(t, gw, localPeer)
	defer client.cleanup()

	var sbOut clefpb.SandboxSettings
	res := client.call(t, "upsert-backup", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_UPSERT, &clefpb.SandboxProfileUpsertRequest{
		Id:       "backup",
		Name:     "Backup Account",
		Priority: 1,
	}, &sbOut)
	if !res.GetOk() {
		t.Fatalf("upsert backup failed: %+v", res.GetError())
	}
	writeProfileCodexAuth(t, gw, "backup")

	var sess clefpb.Session
	res = client.call(t, "create-sess", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:  "Manual Failover Session",
		ToolId: "codex",
	}, &sess)
	if !res.GetOk() {
		t.Fatalf("create session failed: %+v", res.GetError())
	}

	var sendResp clefpb.SendPromptResponse
	res = client.call(t, "send-1", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ToolId:    "codex",
		Prompt:    "summarize repository layout",
	}, &sendResp)
	if !res.GetOk() {
		t.Fatalf("session send failed: %+v", res.GetError())
	}

	firstDone := client.collector.waitCompletion(t)
	if firstDone.GetStatus() != "failed" {
		t.Fatalf("expected paused turn failure when auto-switch disabled, got %+v", firstDone)
	}
	calls, drops := stub.snapshot()
	if len(calls) != 1 || len(drops) != 0 {
		t.Fatalf("expected exactly 1 call and 0 drops while paused, got calls=%d drops=%d", len(calls), len(drops))
	}
	notices := client.collector.snapshotRateLimits()
	if len(notices) != 1 {
		t.Fatalf("expected 1 RateLimitHitNotice, got %d", len(notices))
	}
	n := notices[0]
	if n.GetAutoSwitchEnabled() || n.GetAutoSwitched() || n.GetNextCandidateProfileId() != "backup" || n.GetNextCandidateProfileName() != "Backup Account" {
		t.Fatalf("unexpected paused RateLimitHitNotice: %+v", n)
	}

	res = client.call(t, "set-active-resume", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_SET_ACTIVE, &clefpb.SandboxProfileSetActiveRequest{
		ProfileId:         "backup",
		SessionId:         sess.GetId(),
		ResumeAfterSwitch: true,
	}, &sbOut)
	if !res.GetOk() {
		t.Fatalf("set active with resume failed: %+v", res.GetError())
	}

	secondDone := client.collector.waitCompletion(t)
	if secondDone.GetStatus() != "done" || secondDone.GetError() != "" {
		t.Fatalf("expected resumed turn on backup to succeed, got %+v", secondDone)
	}
	calls, drops = stub.snapshot()
	if len(calls) != 2 || calls[1].ExecSpecBase.ProfileID != "backup" {
		t.Fatalf("expected second turn on backup profile, got %d calls: %+v", len(calls), calls)
	}
	if !strings.Contains(calls[1].Prompt, "summarize repository layout") {
		t.Fatalf("expected resumed turn to carry original user prompt, got %q", calls[1].Prompt)
	}
	if len(drops) != 1 || drops[0] != sess.GetId() {
		t.Fatalf("expected DropSession(%q) on manual switch, got %v", sess.GetId(), drops)
	}
}

func TestSandboxProfileDeleteCleanupAndTrustTier(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	gw.registerSandboxProfileHandlers()
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	stub := newFailoverStubAdapter(nil)
	gw.adapters.RegisterAdapter(stub)

	localPeer := PeerContext{Principal: auth.Principal{Kind: "local", Name: "Mac"}, Transport: "unix-socket"}
	localClient := openFailoverPipeClient(t, gw, localPeer)
	defer localClient.cleanup()

	var sbOut clefpb.SandboxSettings
	res := localClient.call(t, "upsert-temp", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_UPSERT, &clefpb.SandboxProfileUpsertRequest{
		Id:   "temp-acct",
		Name: "Temp Account",
	}, &sbOut)
	if !res.GetOk() {
		t.Fatalf("upsert temp-acct failed: %+v", res.GetError())
	}

	var sess clefpb.Session
	res = localClient.call(t, "create-temp-sess", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:            "Temp Session",
		ToolId:           "codex",
		SandboxProfileId: "temp-acct",
	}, &sess)
	if !res.GetOk() || sess.GetSandboxProfileId() != "temp-acct" {
		t.Fatalf("expected session pinned to temp-acct, got ok=%v sess=%+v", res.GetOk(), &sess)
	}

	layout, err := gw.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	if _, statErr := os.Stat(layout.ProfileHome("temp-acct")); statErr != nil {
		t.Fatalf("expected temp-acct profile dir to exist before delete: %v", statErr)
	}

	var delResp clefpb.SandboxProfileDeleteResponse
	res = localClient.call(t, "delete-temp", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_DELETE, &clefpb.SandboxProfileDeleteRequest{
		Id: "temp-acct",
	}, &delResp)
	if !res.GetOk() || !delResp.GetDeleted() || delResp.GetId() != "temp-acct" {
		t.Fatalf("delete temp-acct failed: ok=%v resp=%+v err=%+v", res.GetOk(), &delResp, res.GetError())
	}
	if _, statErr := os.Stat(filepath.Join(layout.Root, "profiles", "temp-acct")); !os.IsNotExist(statErr) {
		t.Fatalf("expected temp-acct dir removed on delete, statErr=%v", statErr)
	}
	if updated := gw.sessionSnapshot(sess.GetId()); updated == nil || updated.GetSandboxProfileId() != "default" {
		t.Fatalf("expected session reassigned to default after profile delete, got %+v", updated)
	}
	_, drops := stub.snapshot()
	if len(drops) != 1 || drops[0] != sess.GetId() {
		t.Fatalf("expected DropSession(%q) when deleting its profile, got %v", sess.GetId(), drops)
	}

	remotePeer := PeerContext{
		Principal:       auth.Principal{Kind: "paired", Name: "Paired iPhone"},
		DevicePubKeyHex: strings.Repeat("c", 64),
		Transport:       "iroh-p2p",
	}
	remoteClient := openFailoverPipeClient(t, gw, remotePeer)
	defer remoteClient.cleanup()

	var listResp clefpb.SandboxProfileListResponse
	res = remoteClient.call(t, "remote-list", clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_LIST, nil, &listResp)
	if !res.GetOk() {
		t.Fatalf("expected paired remote to list sandbox profiles, got err=%+v", res.GetError())
	}
	for _, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_UPSERT,
		clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_DELETE,
		clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_SET_ACTIVE,
		clefpb.ClefOp_CLEF_OP_SANDBOX_PROFILE_SET_FAILOVER,
	} {
		denied := remoteClient.call(t, "remote-deny-"+op.String(), op, nil, nil)
		if denied.GetOk() || denied.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected PERMISSION_DENIED for remote %s, got ok=%v err=%+v", op.String(), denied.GetOk(), denied.GetError())
		}
	}
}
