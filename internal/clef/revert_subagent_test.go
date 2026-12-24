package clef

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

type spyDropAdapter struct {
	mu      sync.Mutex
	dropped []string
}

func (s *spyDropAdapter) SupportsTool(_ string) bool { return false }
func (s *spyDropAdapter) Steer(_, _ string) error    { return adapters.ErrSteerNotSupported }
func (s *spyDropAdapter) Interrupt(_ string) error   { return adapters.ErrSessionNotActive }
func (s *spyDropAdapter) RespondApproval(_, _, _ string) error {
	return adapters.ErrApprovalNotSupported
}
func (s *spyDropAdapter) RespondUserInput(_, _ string, _ map[string][]string) error {
	return adapters.ErrUserInputNotSupported
}
func (s *spyDropAdapter) CompactThread(_ context.Context, _ string) error {
	return adapters.ErrCompactNotSupported
}
func (s *spyDropAdapter) HasThread(_ string) bool { return false }
func (s *spyDropAdapter) Close() error            { return nil }
func (s *spyDropAdapter) RunTurn(_ context.Context, _ adapters.TurnRequest, _ adapters.EventSink) (adapters.TurnResult, error) {
	return adapters.TurnResult{}, adapters.ErrFallbackPTY
}

func (s *spyDropAdapter) DropSession(sessionID string) {
	s.mu.Lock()
	s.dropped = append(s.dropped, sessionID)
	s.mu.Unlock()
}

func (s *spyDropAdapter) reset() {
	s.mu.Lock()
	s.dropped = nil
	s.mu.Unlock()
}

func (s *spyDropAdapter) hasDropped(sessionID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Contains(s.dropped, sessionID)
}

func waitBusDeltaForSession(
	t *testing.T,
	ch <-chan bus.BusEvent,
	sessionID string,
	wantOp clefpb.SyncDeltaOp,
	timeout time.Duration,
) bus.BusEvent {
	t.Helper()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case ev := <-ch:
			if ev.DeltaOp == int32(wantOp) && (sessionID == "" || ev.SessionID == sessionID) {
				return ev
			}
		case <-timer.C:
			t.Fatalf("timed out waiting for bus delta op=%s session=%s", wantOp.String(), sessionID)
		}
	}
}

func TestSessionRevertGitChatCodeOnlyChatOnlyAndAutoNaming(t *testing.T) {
	ctx := context.Background()
	gw, userHome := newWave2BGateway(t, nil)
	spy := &spyDropAdapter{}
	installTestAdapter(t, gw, spy)

	repoDir := filepath.Join(userHome, "revert-repo")
	initWave2BGitRepo(t, repoDir)

	if err := os.WriteFile(filepath.Join(repoDir, ".gitignore"), []byte("*.ignored\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "app.go"), []byte("v0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := projects.RunGit(ctx, repoDir, "add", ".gitignore", "app.go"); err != nil {
		t.Fatalf("git add: %v (%s)", err, out)
	}
	if out, err := projects.RunGit(ctx, repoDir, "commit", "-m", "seed app"); err != nil {
		t.Fatalf("git commit: %v (%s)", err, out)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "app.go"), []byte("stash-wip\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := projects.RunGit(ctx, repoDir, "stash", "push", "-m", "user-stash-keep"); err != nil {
		t.Fatalf("git stash push: %v (%s)", err, out)
	}
	stashBefore, err := projects.RunGit(ctx, repoDir, "stash", "list")
	if err != nil {
		t.Fatalf("git stash list: %v", err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "keep.ignored"), []byte("ignore-me\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	localPeer := PeerContext{Transport: "unix-socket"}
	mobilePeer := PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: strings.Repeat("d", 64)}

	for _, localOnlyOp := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_SESSION_REVERT,
		clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW,
		clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY,
	} {
		if code, _, _, allowed := AuthorizeOp(mobilePeer, localOnlyOp); allowed || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected paired remote peer denied on %s, got allowed=%v code=%v", localOnlyOp.String(), allowed, code)
		}
		if code, _, _, allowed := AuthorizeOp(localPeer, localOnlyOp); !allowed || code != clefpb.StatusCode_STATUS_CODE_OK {
			t.Fatalf("expected local IPC allowed on %s, got allowed=%v code=%v", localOnlyOp.String(), allowed, code)
		}
	}

	projMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name:            "RevertProj",
		Dir:             repoDir,
		CoordinatorTool: "claude",
	})
	if err != nil {
		t.Fatalf("PROJECT_CREATE: %v", err)
	}
	proj := projMsg.(*clefpb.Project)

	sessMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:     "New Chat",
		ProjectId: proj.GetId(),
		ToolId:    "claude",
	})
	if err != nil {
		t.Fatalf("SESSION_CREATE: %v", err)
	}
	sess := sessMsg.(*clefpb.Session)
	sid := sess.GetId()

	if _, err := invokePeerOp(t, gw, mobilePeer, clefpb.ClefOp_CLEF_OP_SESSION_REVERT, &clefpb.RevertSessionRequest{
		SessionId:    sid,
		CheckpointId: "run-any",
		RevertGit:    true,
		RevertChat:   true,
	}); err == nil {
		t.Fatal("expected remote peer rejected inside opSessionRevert")
	}

	baseline, err := projects.InspectBaseline(ctx, proj.GetDir())
	if err != nil {
		t.Fatal(err)
	}
	gw.toolExecHook = func(_ context.Context, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		workDir, err := gw.resolveWritableSessionDir(proj.GetId(), sendReq.GetSessionId())
		if err != nil {
			return parsedCLIOutput{}, err
		}
		prompt := sendReq.GetPrompt()
		if strings.Contains(prompt, "Implement alpha feature") {
			if wErr := os.WriteFile(filepath.Join(workDir, "app.go"), []byte("v1\n"), 0o644); wErr != nil {
				return parsedCLIOutput{}, wErr
			}
			if wErr := os.WriteFile(filepath.Join(workDir, "turn1.txt"), []byte("t1\n"), 0o644); wErr != nil {
				return parsedCLIOutput{}, wErr
			}
			return parsedCLIOutput{Text: "Turn 1 completed alpha-unique-token"}, nil
		}
		if wErr := os.WriteFile(filepath.Join(workDir, "app.go"), []byte("v2\n"), 0o644); wErr != nil {
			return parsedCLIOutput{}, wErr
		}
		if wErr := os.WriteFile(filepath.Join(workDir, "turn2.txt"), []byte("t2\n"), 0o644); wErr != nil {
			return parsedCLIOutput{}, wErr
		}
		return parsedCLIOutput{Text: "Turn 2 completed beta-unique-token"}, nil
	}

	busCh, unsubBus := gw.cfg.Bus.Subscribe()
	defer unsubBus()

	turn1Prompt := "Implement alpha feature\nwith extra details"
	send1Msg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sid,
		ToolId:    "claude",
		Prompt:    turn1Prompt, WorkspaceMode: "write", BaselineMode: "current", BaselineRevision: baseline.Revision,
	})
	if err != nil {
		t.Fatalf("SESSION_SEND turn 1: %v", err)
	}
	send1 := send1Msg.(*clefpb.SendPromptResponse)
	waitBusDeltaForSession(t, busCh, sid, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, 5*time.Second)

	workDir, err := gw.resolveWritableSessionDir(proj.GetId(), sid)
	if err != nil || workDir == proj.GetDir() {
		t.Fatalf("isolated workspace missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(workDir, "keep.ignored")); !os.IsNotExist(err) {
		t.Fatalf("copied ignored file: %v", err)
	}
	if err := os.WriteFile(filepath.Join(workDir, "keep.ignored"), []byte("ignore-me\n"), 0600); err != nil {
		t.Fatal(err)
	}
	namedSess := gw.sessionSnapshot(sid)
	if namedSess == nil || namedSess.GetTitle() != "Implement alpha feature" {
		t.Fatalf("expected auto-named single-line title, got %+v", namedSess)
	}

	turn2Prompt := "Refactor beta module"
	send2Msg, err := invokeKeyedPeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sid,
		ToolId:    "claude",
		Prompt:    turn2Prompt, WorkspaceMode: "write",
	}, "idem-turn-2")
	if err != nil {
		t.Fatalf("SESSION_SEND turn 2: %v", err)
	}
	send2 := send2Msg.(*clefpb.SendPromptResponse)
	waitBusDeltaForSession(t, busCh, sid, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, 5*time.Second)

	if titleAfter2 := gw.sessionSnapshot(sid).GetTitle(); titleAfter2 != "Implement alpha feature" {
		t.Fatalf("expected second prompt not to overwrite auto-named title, got %q", titleAfter2)
	}

	loadBeforeMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: sid,
		Limit:     20,
	})
	if err != nil {
		t.Fatalf("LOAD_BLOCKS before revert: %v", err)
	}
	loadBefore := loadBeforeMsg.(*clefpb.LoadSessionBlocksResponse)
	if len(loadBefore.GetBlocks()) != 4 {
		t.Fatalf("expected 4 blocks across 2 turns, got %d", len(loadBefore.GetBlocks()))
	}
	userBlock2 := loadBefore.GetBlocks()[2]
	if userBlock2.GetMeta().GetCheckpointId() != send2.GetRunId() ||
		userBlock2.GetMeta().GetEventSeq() != send2.GetUserEventSeq() ||
		!userBlock2.GetMeta().GetHasGitCheckpoint() ||
		userBlock2.GetMeta().GetIdempotencyKey() != "idem-turn-2" {
		t.Fatalf("expected checkpoint and idempotency metadata on user prompt block, got %+v", userBlock2.GetMeta())
	}

	spy.reset()
	revertBothMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_REVERT, &clefpb.RevertSessionRequest{
		SessionId:    sid,
		CheckpointId: send2.GetRunId(),
		RevertGit:    true,
		RevertChat:   true,
	})
	if err != nil {
		t.Fatalf("SESSION_REVERT git+chat: %v", err)
	}
	revertBoth := revertBothMsg.(*clefpb.RevertSessionResponse)
	if !revertBoth.GetGitReverted() || !revertBoth.GetChatReverted() ||
		revertBoth.GetRestoredPrompt() != turn2Prompt ||
		revertBoth.GetFilesRestored() < 2 ||
		revertBoth.GetRestoredTreeSha() == "" ||
		revertBoth.GetRevertedSeq() != send2.GetUserEventSeq()-1 {
		t.Fatalf("unexpected git+chat revert response: %+v", revertBoth)
	}
	if !spy.hasDropped(sid) {
		t.Fatal("expected DropSession called unconditionally on git+chat revert")
	}

	waitBusDeltaForSession(t, busCh, sid, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DIFF_UPDATED, 5*time.Second)
	revEv := waitBusDeltaForSession(t, busCh, sid, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_REVERTED, 5*time.Second)
	var revPayload clefpb.SessionRevertedPayload
	if err := proto.Unmarshal(revEv.RawProto, &revPayload); err != nil {
		t.Fatalf("unmarshal SessionRevertedPayload: %v", err)
	}
	if !revPayload.GetGitReverted() || !revPayload.GetChatReverted() || revPayload.GetCheckpointId() != send2.GetRunId() {
		t.Fatalf("unexpected SessionRevertedPayload: %+v", &revPayload)
	}

	appAfterBoth, err := os.ReadFile(filepath.Join(workDir, "app.go"))
	if err != nil || string(appAfterBoth) != "v1\n" {
		t.Fatalf("expected app.go restored to v1, got %q err=%v", string(appAfterBoth), err)
	}
	if _, err := os.Stat(filepath.Join(workDir, "turn1.txt")); err != nil {
		t.Fatalf("expected turn1.txt preserved, err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(workDir, "turn2.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected turn2.txt removed, stat err=%v", err)
	}
	if data, err := os.ReadFile(filepath.Join(workDir, "keep.ignored")); err != nil || string(data) != "ignore-me\n" {
		t.Fatalf("expected ignored file preserved, got %q err=%v", string(data), err)
	}
	if data, err := os.ReadFile(filepath.Join(repoDir, "app.go")); err != nil || string(data) != "v0\n" {
		t.Fatalf("source changed: %q %v", data, err)
	}
	stashAfterBoth, err := projects.RunGit(ctx, repoDir, "stash", "list")
	if err != nil || stashAfterBoth != stashBefore {
		t.Fatalf("expected user git stash untouched: before=%q after=%q err=%v", stashBefore, stashAfterBoth, err)
	}

	loadAfterBothMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: sid,
		Limit:     20,
	})
	if err != nil {
		t.Fatalf("LOAD_BLOCKS after git+chat revert: %v", err)
	}
	if got := len(loadAfterBothMsg.(*clefpb.LoadSessionBlocksResponse).GetBlocks()); got != 2 {
		t.Fatalf("expected 2 blocks retained after turn 2 revert, got %d", got)
	}

	searchBetaMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_SEARCH, &clefpb.SessionSearchRequest{Query: "beta-unique-token"})
	if err != nil {
		t.Fatalf("SESSION_SEARCH beta: %v", err)
	}
	if len(searchBetaMsg.(*clefpb.SessionSearchResponse).GetHits()) != 0 {
		t.Fatalf("expected truncated beta token absent from search")
	}
	searchAlphaMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_SEARCH, &clefpb.SessionSearchRequest{Query: "alpha-unique-token"})
	if err != nil {
		t.Fatalf("SESSION_SEARCH alpha: %v", err)
	}
	if len(searchAlphaMsg.(*clefpb.SessionSearchResponse).GetHits()) != 1 {
		t.Fatalf("expected retained alpha token searchable")
	}

	spy.reset()
	revertCodeMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_REVERT, &clefpb.RevertSessionRequest{
		SessionId:    sid,
		CheckpointId: send1.GetRunId(),
		RevertGit:    true,
		RevertChat:   false,
	})
	if err != nil {
		t.Fatalf("SESSION_REVERT code-only: %v", err)
	}
	revertCode := revertCodeMsg.(*clefpb.RevertSessionResponse)
	if !revertCode.GetGitReverted() || revertCode.GetChatReverted() || revertCode.GetRestoredPrompt() != turn1Prompt {
		t.Fatalf("unexpected code-only revert response: %+v", revertCode)
	}
	if !spy.hasDropped(sid) {
		t.Fatal("expected DropSession called on code-only revert")
	}
	appAfterCode, err := os.ReadFile(filepath.Join(workDir, "app.go"))
	if err != nil || string(appAfterCode) != "v0\n" {
		t.Fatalf("expected app.go restored to v0, got %q err=%v", string(appAfterCode), err)
	}
	if _, err := os.Stat(filepath.Join(workDir, "turn1.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected turn1.txt removed on code-only revert, stat err=%v", err)
	}
	loadAfterCodeMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: sid,
		Limit:     20,
	})
	if err != nil || len(loadAfterCodeMsg.(*clefpb.LoadSessionBlocksResponse).GetBlocks()) != 2 {
		t.Fatalf("expected chat preserved on code-only revert, err=%v", err)
	}

	if err := os.WriteFile(filepath.Join(workDir, "app.go"), []byte("keep-code-v3\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	spy.reset()
	revertChatMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_REVERT, &clefpb.RevertSessionRequest{
		SessionId:  sid,
		UpToSeq:    send1.GetUserEventSeq(),
		RevertGit:  false,
		RevertChat: true,
	})
	if err != nil {
		t.Fatalf("SESSION_REVERT chat-only: %v", err)
	}
	revertChat := revertChatMsg.(*clefpb.RevertSessionResponse)
	if revertChat.GetGitReverted() || !revertChat.GetChatReverted() || revertChat.GetRevertedSeq() != 0 {
		t.Fatalf("unexpected chat-only revert response: %+v", revertChat)
	}
	if !spy.hasDropped(sid) {
		t.Fatal("expected DropSession called on chat-only revert")
	}
	appAfterChat, err := os.ReadFile(filepath.Join(workDir, "app.go"))
	if err != nil || string(appAfterChat) != "keep-code-v3\n" {
		t.Fatalf("expected code untouched on chat-only revert, got %q err=%v", string(appAfterChat), err)
	}
	loadAfterChatMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: sid,
		Limit:     20,
	})
	if err != nil || len(loadAfterChatMsg.(*clefpb.LoadSessionBlocksResponse).GetBlocks()) != 0 {
		t.Fatalf("expected 0 blocks after chat-only revert to turn 1, err=%v", err)
	}
}

func TestAutoNamingTruncatesLongPromptAndRespectsCustomTitle(t *testing.T) {
	longPrompt := "\n   Build   a comprehensive distributed checkpoint rollback engine across multi-repo workspaces\nsecond line ignored"
	got := summarizePromptTitle(longPrompt)
	if len([]rune(got)) > maxAutoSessionTitleRunes || strings.Contains(got, "\n") || !strings.HasSuffix(got, "...") {
		t.Fatalf("unexpected summarized title %q (len=%d)", got, len([]rune(got)))
	}

	gw, _ := newWave2BGateway(t, nil)
	localPeer := PeerContext{Transport: "unix-socket"}
	sessMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:  "Custom Architecture Review",
		ToolId: "claude",
	})
	if err != nil {
		t.Fatalf("SESSION_CREATE: %v", err)
	}
	sess := sessMsg.(*clefpb.Session)
	gw.maybeAutoNameSession(sess.GetId(), "Should not replace custom title")
	if gotTitle := gw.sessionSnapshot(sess.GetId()).GetTitle(); gotTitle != "Custom Architecture Review" {
		t.Fatalf("expected custom title preserved, got %q", gotTitle)
	}
}

func TestSubagentDrilldownIncrementalMergeCoordinatorSyncAndRestartPersistence(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "subagent-repo")
	initWave2BGitRepo(t, repoDir)

	gw1 := openStageATestGateway(t, solirHome, userHome)
	localPeer := PeerContext{Transport: "unix-socket"}

	projMsg, err := invokePeerOp(t, gw1, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name:            "SubagentProj",
		Dir:             repoDir,
		CoordinatorTool: "claude",
	})
	if err != nil {
		t.Fatalf("PROJECT_CREATE: %v", err)
	}
	proj := projMsg.(*clefpb.Project)
	mainID := proj.GetMainSessionId()

	parentSID := "sess-parent-bridge"
	bridge := newStructuredStreamBridge(gw1, context.Background(), nil, parentSID, proj.GetId(), "run-sub-1", "claude", "claude-sonnet-4", "blk-main")
	bridge.handleEvent(adapters.CanonicalEvent{
		Kind: adapters.EventSubagentUpdated,
		Subagent: &adapters.SubagentEvent{
			ID:              "sub-audit-1",
			Role:            "security-auditor",
			ToolID:          "claude",
			Model:           "claude-sonnet-4",
			Status:          "running",
			Summary:         "Auditing token validation",
			Prompt:          "Audit auth token validation across gateway",
			StartedAtUnixMs: 1700000001000,
			ToolCalls:       []string{"read_file", "grep"},
		},
	})
	bridge.handleEvent(adapters.CanonicalEvent{
		Kind: adapters.EventSubagentUpdated,
		Subagent: &adapters.SubagentEvent{
			ID:           "sub-audit-1",
			Status:       "completed",
			Output:       "All 3 invariants verified",
			DurationMs:   2450,
			InputTokens:  1400,
			OutputTokens: 320,
			ToolCalls:    []string{"grep", "go_test"},
		},
	})

	bridgeSubs := gw1.orch.ExportSubagents()[parentSID]
	if len(bridgeSubs) != 1 {
		t.Fatalf("expected 1 persisted bridge subagent, got %d", len(bridgeSubs))
	}
	sub := bridgeSubs[0]
	if sub.GetPrompt() != "Audit auth token validation across gateway" ||
		sub.GetOutput() != "All 3 invariants verified" ||
		sub.GetStartedAtUnixMs() != 1700000001000 ||
		sub.GetDurationMs() != 2450 ||
		sub.GetInputTokens() != 1400 ||
		sub.GetOutputTokens() != 320 ||
		sub.GetStatus() != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED ||
		!slices.Equal(sub.GetToolCalls(), []string{"read_file", "grep", "go_test"}) {
		t.Fatalf("unexpected merged subagent activity: %+v", sub)
	}

	stopStarted := make(chan struct{})
	gw1.toolExecHook = func(runCtx context.Context, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		prompt := sendReq.GetPrompt()
		if strings.Contains(prompt, "block-until-stopped") {
			close(stopStarted)
			<-runCtx.Done()
			return parsedCLIOutput{}, runCtx.Err()
		}
		return parsedCLIOutput{Text: "Worker report ready"}, nil
	}

	busCh, unsubBus := gw1.cfg.Bus.Subscribe()
	defer unsubBus()

	child1Msg, err := invokePeerOp(t, gw1, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:           "Analyzer Thread",
		ProjectId:       proj.GetId(),
		ParentSessionId: mainID,
		ToolId:          "claude",
	})
	if err != nil {
		t.Fatalf("create child1: %v", err)
	}
	child1 := child1Msg.(*clefpb.Session)
	gw1.launchAsyncThreadTurn(proj.GetId(), mainID, child1, "run-child-1", &clefpb.SendPromptRequest{
		SessionId: child1.GetId(),
		ToolId:    "claude",
		Prompt:    "Analyze checkpoint storage",
	}, "", "on_all_completed")

	waitSubagentStatus(t, busCh, child1.GetId(), clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED, 5*time.Second)

	child2Msg, err := invokePeerOp(t, gw1, localPeer, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:           "Long Thread",
		ProjectId:       proj.GetId(),
		ParentSessionId: mainID,
		ToolId:          "claude",
	})
	if err != nil {
		t.Fatalf("create child2: %v", err)
	}
	child2 := child2Msg.(*clefpb.Session)
	gw1.launchAsyncThreadTurn(proj.GetId(), mainID, child2, "run-child-2", &clefpb.SendPromptRequest{
		SessionId: child2.GetId(),
		ToolId:    "claude",
		Prompt:    "block-until-stopped task",
	}, "", "on_all_completed")

	select {
	case <-stopStarted:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for child2 turn to start")
	}

	stopRaw, err := json.Marshal(map[string]string{"thread_id": child2.GetId()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gw1.coordStopThread(proj.GetId(), stopRaw); err != nil {
		t.Fatalf("coordStopThread: %v", err)
	}
	waitSubagentStatus(t, busCh, child2.GetId(), clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED, 5*time.Second)

	if err := gw1.Close(); err != nil {
		t.Fatalf("gw1.Close: %v", err)
	}

	gw2 := openStageATestGateway(t, solirHome, userHome)
	defer func() { _ = gw2.Close() }()

	restoredBridge := gw2.orch.ExportSubagents()[parentSID]
	if len(restoredBridge) != 1 ||
		restoredBridge[0].GetPrompt() != "Audit auth token validation across gateway" ||
		restoredBridge[0].GetOutput() != "All 3 invariants verified" ||
		restoredBridge[0].GetDurationMs() != 2450 ||
		restoredBridge[0].GetInputTokens() != 1400 ||
		!slices.Equal(restoredBridge[0].GetToolCalls(), []string{"read_file", "grep", "go_test"}) {
		t.Fatalf("expected bridge subagent persisted across restart, got %+v", restoredBridge)
	}

	restoredCoord := gw2.orch.ExportSubagents()[mainID]
	if len(restoredCoord) != 2 {
		t.Fatalf("expected 2 coordinator subagents persisted across restart, got %+v", restoredCoord)
	}
	var sawChild1, sawChild2 bool
	for _, item := range restoredCoord {
		if item.GetChildSessionId() == child1.GetId() &&
			item.GetPrompt() == "Analyze checkpoint storage" &&
			item.GetOutput() == "Worker report ready" &&
			item.GetStatus() == clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED &&
			item.GetDurationMs() > 0 {
			sawChild1 = true
		}
		if item.GetChildSessionId() == child2.GetId() &&
			item.GetStatus() == clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED {
			sawChild2 = true
		}
	}
	if !sawChild1 || !sawChild2 {
		t.Fatalf("expected both coordinator subagents restored with full drilldown fields, got %+v", restoredCoord)
	}

	clientConn, cleanupPipe := startPeerPipe(t, gw2, PeerContext{
		Principal: auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport: "unix-socket",
	})
	defer cleanupPipe()

	replayedSubs := callBootstrapAndCaptureSubagents(t, clientConn)
	if len(replayedSubs) < 3 {
		t.Fatalf("expected >=3 replayed subagent drilldown deltas on bootstrap, got %d", len(replayedSubs))
	}
}

func waitSubagentStatus(
	t *testing.T,
	ch <-chan bus.BusEvent,
	subagentID string,
	want clefpb.SubagentStatus,
	timeout time.Duration,
) {
	t.Helper()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case ev := <-ch:
			if ev.DeltaOp != int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_SUBAGENT_UPDATED) {
				continue
			}
			var act clefpb.SubagentActivity
			if proto.Unmarshal(ev.RawProto, &act) == nil && act.GetId() == subagentID && act.GetStatus() == want {
				return
			}
		case <-timer.C:
			t.Fatalf("timed out waiting for subagent %q status %s", subagentID, want.String())
		}
	}
}

func callBootstrapAndCaptureSubagents(t *testing.T, conn net.Conn) []*clefpb.SubagentActivity {
	t.Helper()
	rawReq, err := proto.Marshal(&clefpb.RpcRequest{
		ReqId: "boot-subagents",
		Op:    clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn, bus.FrameKindRPCReq, rawReq); err != nil {
		t.Fatalf("EncodeFrame bootstrap: %v", err)
	}
	var out []*clefpb.SubagentActivity
	for {
		kind, body, err := bus.DecodeFrame(conn)
		if err != nil {
			t.Fatalf("DecodeFrame bootstrap: %v", err)
		}
		if kind == bus.FrameKindSyncDelta {
			var delta clefpb.SyncDelta
			if proto.Unmarshal(body, &delta) == nil && delta.GetOp() == clefpb.SyncDeltaOp_SYNC_DELTA_OP_SUBAGENT_UPDATED {
				var act clefpb.SubagentActivity
				if proto.Unmarshal(delta.GetPayload(), &act) == nil {
					out = append(out, &act)
				}
			}
			continue
		}
		if kind == bus.FrameKindRPCRes {
			var res clefpb.RpcResponse
			if err := proto.Unmarshal(body, &res); err != nil {
				t.Fatal(err)
			}
			if !res.GetOk() {
				t.Fatalf("bootstrap failed: %+v", res.GetError())
			}
			return out
		}
	}
}

func TestRuntimeSwitchResetsProviderThreadOnly(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	spy := &spyDropAdapter{}
	installTestAdapter(t, g, spy)
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "claude"})
	if err != nil {
		t.Fatal(err)
	}
	sid := sess.GetId()
	g.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "answer"}, nil
	}
	for _, tool := range []string{"claude", "codex", "claude"} {
		spy.reset()
		previous := g.sessionSnapshot(sid).GetToolId()
		input := &clefpb.SendPromptRequest{SessionId: sid, Prompt: "continue", ToolId: tool, WorkspaceMode: "read", HandoffConfirmed: previous != tool, HandoffContext: map[bool]string{true: "keep the original request"}[previous != tool]}
		if previous != tool {
			bindTestPreview(t, g, input)
		}
		if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_SEND, input); err != nil {
			t.Fatal(err)
		}
		g.asyncWG.Wait()
		if (previous != tool) != spy.hasDropped(sid) || g.sessionSnapshot(sid).GetToolId() != tool {
			t.Fatalf("wrong thread lifetime for %s to %s", previous, tool)
		}
	}
	history, err := g.cfg.Sessions.Replay(sid, 0)
	if err != nil || len(history) != 6 {
		t.Fatalf("provider change lost local history: %v %v", history, err)
	}
}

func (*spyDropAdapter) Capabilities() adapters.Capabilities { return adapters.Capabilities{} }
