package clef

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/httpbody"
	"google.golang.org/protobuf/proto"
)

type waveTestEnv struct {
	gw         *Gateway
	solirHome  string
	userHome   string
	clientPipe net.Conn
	client     *http.Client
	coordCfg   coordRunConfig
	project    *clefpb.Project
	mainID     string
	devPriv    ed25519.PrivateKey
	devPubHex  string
}

func newWaveTestEnv(t *testing.T) *waveTestEnv {
	t.Helper()
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Logf("close gateway: %v", err)
		}
	})

	devPub, devPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	devPubHex := hex.EncodeToString(devPub)

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{
			Principal:       auth.Principal{Kind: "local", Name: "Test Mac"},
			DevicePubKeyHex: devPubHex,
			Transport:       "unix-socket",
		})
	}()
	t.Cleanup(func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	})

	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "wave-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "WaveProj", Dir: repoDir, CoordinatorTool: "claude",
	}, &proj)
	mainID := proj.GetMainSessionId()
	coordCfg, _, err := gw.prepareCoordinatorForRun(mainID)
	if err != nil {
		t.Fatalf("prepareCoordinatorForRun: %v", err)
	}
	httpClient := newUnixCoordClient(coordCfg.SocketPath)
	t.Cleanup(httpClient.CloseIdleConnections)

	return &waveTestEnv{
		gw:         gw,
		solirHome:  solirHome,
		userHome:   userHome,
		clientPipe: clientPipe,
		client:     httpClient,
		coordCfg:   coordCfg,
		project:    &proj,
		mainID:     mainID,
		devPriv:    devPriv,
		devPubHex:  devPubHex,
	}
}

func callCoordToolDirect(
	client *http.Client,
	sockPath, token, projectID, sessionID, name string,
	input any,
) (map[string]any, error) {
	if sockPath == "" {
		return nil, errors.New("empty coordinator socket path")
	}
	rawInput, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(coordinatorToolCallReq{
		ID:    "tool-" + name,
		Name:  name,
		Input: rawInput,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://unix/tool", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Solir-Project-Id", projectID)
	req.Header.Set("X-Solir-Session-Id", sessionID)

	status, raw, err := httpbody.Do(client, req, 16<<20)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("tool %s HTTP %d: %s", name, status, string(raw))
	}
	var toolRes struct {
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := json.Unmarshal(raw, &toolRes); err != nil {
		return nil, fmt.Errorf("decode %s response %q: %w", name, string(raw), err)
	}
	if len(toolRes.Content) == 0 {
		return nil, fmt.Errorf("tool %s returned empty content", name)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(toolRes.Content[0].Text), &out); err != nil {
		return map[string]any{"raw": toolRes.Content[0].Text}, nil
	}
	return out, nil
}

func waitPromptChannel(t *testing.T, ch <-chan string, label string) string {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", label)
		return ""
	}
}

func TestCoordinationWaveKnowledgeArtifactsAndMemoryTracking(t *testing.T) {
	env := newWaveTestEnv(t)
	started := make(chan string, 2)
	release := make(chan struct{})
	wakeupCh := make(chan string, 2)

	env.gw.toolExecHook = func(_ context.Context, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		sessionID := sendReq.GetSessionId()
		prompt := sendReq.GetPrompt()
		if sessionID == env.mainID {
			wakeupCh <- prompt
			return parsedCLIOutput{Text: "Wave synthesized"}, nil
		}
		started <- sessionID
		<-release
		childCfg, _, err := env.gw.prepareCoordinatorForRun(sessionID)
		if err != nil {
			return parsedCLIOutput{}, err
		}
		childClient := newUnixCoordClient(childCfg.SocketPath)
		defer childClient.CloseIdleConnections()
		if strings.Contains(prompt, "artifact-task") {
			if _, err := callCoordToolDirect(childClient, childCfg.SocketPath, childCfg.Token, env.project.GetId(), sessionID, "project_artifact_write", map[string]any{
				"path": "reports/wave.md", "title": "Wave Report", "content": "# Wave\nAll clear.",
			}); err != nil {
				return parsedCLIOutput{}, err
			}
			return parsedCLIOutput{Text: "wrote artifact"}, nil
		}
		if _, err := callCoordToolDirect(childClient, childCfg.SocketPath, childCfg.Token, env.project.GetId(), sessionID, "project_memory_write", map[string]any{
			"content": "Always verify wave summaries.",
		}); err != nil {
			return parsedCLIOutput{}, err
		}
		return parsedCLIOutput{Text: "updated memory"}, nil
	}

	a1 := postCoordinatorTool(t, env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title": "ArtThread", "prompt": "artifact-task", "wait": false,
	})
	a2 := postCoordinatorTool(t, env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title": "MemThread", "prompt": "memory-task", "wait": false,
	})
	if a1["wave_id"] == "" || a1["wave_id"] != a2["wave_id"] {
		t.Fatalf("expected matching wave_id on parallel dispatch, got a1=%+v a2=%+v", a1, a2)
	}

	waitPromptChannel(t, started, "first worker start")
	waitPromptChannel(t, started, "second worker start")
	close(release)

	wakeup := waitPromptChannel(t, wakeupCh, "all_done wakeup")
	if !strings.Contains(wakeup, `"reports/wave.md"`) || !strings.Contains(wakeup, `"memory_updated":true`) {
		t.Fatalf("expected produced_artifacts and memory_updated in wakeup, got %s", wakeup)
	}

	env.gw.asyncWG.Wait()
	env.gw.asyncMu.Lock()
	remainingWaves := len(env.gw.ledger.ActiveWaves)
	env.gw.asyncMu.Unlock()
	if remainingWaves != 0 {
		t.Fatalf("expected activeWaves cleared after completion, got %d", remainingWaves)
	}
}

func TestCoordinationWaveFailureOrAllDoneEscalation(t *testing.T) {
	env := newWaveTestEnv(t)
	bStarted := make(chan struct{}, 1)
	releaseB := make(chan struct{})
	wakeupCh := make(chan string, 2)

	env.gw.toolExecHook = func(_ context.Context, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		sessionID := sendReq.GetSessionId()
		prompt := sendReq.GetPrompt()
		if sessionID == env.mainID {
			wakeupCh <- prompt
			return parsedCLIOutput{Text: "Handled escalation"}, nil
		}
		if strings.Contains(prompt, "fail-fast") {
			return parsedCLIOutput{}, errors.New("simulated worker crash")
		}
		bStarted <- struct{}{}
		<-releaseB
		return parsedCLIOutput{Text: "slow worker ok"}, nil
	}

	slow := postCoordinatorTool(t, env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title": "SlowThread", "prompt": "slow-ok", "wait": false, "wake_policy": "failure_or_all_done",
	})
	select {
	case <-bStarted:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for slow thread start")
	}

	fast := postCoordinatorTool(t, env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title": "FailThread", "prompt": "fail-fast", "wait": false, "wake_policy": "failure_or_all_done",
	})

	fastID := fast["thread_id"].(string)
	slowID := slow["thread_id"].(string)

	firstWakeup := waitPromptChannel(t, wakeupCh, "fast failure escalation")
	if !strings.Contains(firstWakeup, "Fast failure escalation triggered") || !strings.Contains(firstWakeup, fastID) {
		t.Fatalf("expected fast failure escalation mentioning %s, got %s", fastID, firstWakeup)
	}
	if strings.Contains(firstWakeup, slowID) {
		t.Fatalf("fast escalation must not include still-running slow thread %s: %s", slowID, firstWakeup)
	}

	var blocks clefpb.LoadSessionBlocksResponse
	callGatewayTestRPC(t, env.clientPipe, "load-err", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: env.mainID, Limit: 50,
	}, &blocks)
	foundErrNotice := false
	for _, blk := range blocks.GetBlocks() {
		if blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE && blk.GetMeta().GetIsError() && strings.Contains(blk.GetContent(), fastID) {
			foundErrNotice = true
			break
		}
	}
	if !foundErrNotice {
		t.Fatalf("expected persisted error notice block for failed thread %s", fastID)
	}

	close(releaseB)
	secondWakeup := waitPromptChannel(t, wakeupCh, "remaining slow completion")
	if !strings.Contains(secondWakeup, slowID) || strings.Contains(secondWakeup, fastID) {
		t.Fatalf("expected second wakeup to include only %s without double-reporting %s, got %s", slowID, fastID, secondWakeup)
	}
}

func TestCoordinationWaveBudgetGuardAndExplicitPrompt(t *testing.T) {
	env := newWaveTestEnv(t)
	env.gw.maxCoordWaves = 2
	var mu sync.Mutex
	mainPrompts := make([]string, 0, 4)
	promptCh := make(chan string, 4)

	env.gw.toolExecHook = func(_ context.Context, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		sessionID := sendReq.GetSessionId()
		prompt := sendReq.GetPrompt()
		if sessionID == env.mainID {
			mu.Lock()
			mainPrompts = append(mainPrompts, prompt)
			mu.Unlock()
			promptCh <- prompt
			return parsedCLIOutput{Text: "ok"}, nil
		}
		return parsedCLIOutput{Text: "worker"}, nil
	}

	for _, wid := range []string{"wave-b1", "wave-b2"} {
		tid := "th-" + wid
		registerFixtureSlot(t, env.gw, env.project.GetId(), env.mainID, tid, wid, "all_done")
		completeFixtureSlot(t, env.gw, env.project.GetId(), env.mainID, wid, orchestration.Summary{
			ThreadID: tid, RunID: "run-" + tid, Title: tid, Status: "done",
		})
		waitPromptChannel(t, promptCh, "autonomous "+wid)
	}

	registerFixtureSlot(t, env.gw, env.project.GetId(), env.mainID, "th-wave-b3", "wave-b3", "all_done")
	completeFixtureSlot(t, env.gw, env.project.GetId(), env.mainID, "wave-b3", orchestration.Summary{
		ThreadID: "th-wave-b3", RunID: "run-th-wave-b3", Title: "th-wave-b3", Status: "done",
	})
	env.gw.asyncWG.Wait()

	mu.Lock()
	autoCount := len(mainPrompts)
	mu.Unlock()
	if autoCount != 2 {
		t.Fatalf("expected 3rd wave blocked by maxCoordWaves=2, got %d turns", autoCount)
	}

	var blocks clefpb.LoadSessionBlocksResponse
	callGatewayTestRPC(t, env.clientPipe, "load-limit", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: env.mainID, Limit: 50,
	}, &blocks)
	foundLimit := false
	for _, blk := range blocks.GetBlocks() {
		if strings.Contains(blk.GetContent(), "Autonomous coordination paused after reaching the wave limit (2)") {
			foundLimit = true
			break
		}
	}
	if !foundLimit {
		t.Fatal("expected wave limit notice in Main Chat blocks")
	}

	env.gw.asyncMu.Lock()
	env.gw.ledger.Pending[env.mainID] = append(env.gw.ledger.Pending[env.mainID], orchestration.Wake{
		ParentSessionID: env.mainID,
		ProjectID:       env.project.GetId(),
		WaveID:          "wave-queued",
		WaveDepth:       2,
		Reason:          "recovered",
		Summaries: []orchestration.Summary{{
			ThreadID: "th-queued-9", Title: "QueuedWorker", Status: "interrupted",
		}},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	env.gw.asyncMu.Unlock()

	var sendRes clefpb.SendPromptResponse
	callGatewayTestRPC(t, env.clientPipe, "user-send", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: env.mainID, ToolId: "claude", Prompt: "Summarize status",
	}, &sendRes)
	if got := waitPromptChannel(t, promptCh, "explicit prompt"); got != "Summarize status" {
		t.Fatalf("implicit background context: %q", got)
	}
	env.gw.asyncMu.Lock()
	defer env.gw.asyncMu.Unlock()
	if len(env.gw.ledger.Pending[env.mainID]) != 1 {
		t.Fatal("pending summaries consumed without permission")
	}

}

func connectWaveTestPipe(t *testing.T, gw *Gateway) (net.Conn, func()) {
	t.Helper()
	return startPeerPipe(t, gw, PeerContext{Transport: "unix-socket"})
}

func TestCoordinationWaveRestartRecovery(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "repo")
	initGatewayGitRepo(t, repoDir)

	gw1 := openTestProjectGateway(t, solirHome, userHome)
	pipe1, cleanup1 := connectWaveTestPipe(t, gw1)
	var proj clefpb.Project
	callGatewayTestRPC(t, pipe1, "rec-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "RecoverProj", Dir: repoDir, CoordinatorTool: "claude",
	}, &proj)
	mainID := proj.GetMainSessionId()

	var child clefpb.Session
	callGatewayTestRPC(t, pipe1, "rec-child", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title: "CrashedWorker", ProjectId: proj.GetId(), ParentSessionId: mainID, ToolId: "claude",
	}, &child)

	gw1.setSessionRunStatus(child.GetId(), "running")
	registerFixtureSlot(t, gw1, proj.GetId(), mainID, child.GetId(), "wave-crash-1", "all_done")

	rawState, err := os.ReadFile(filepath.Join(solirHome, "meta", "gateway_state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawState), "wave-crash-1") {
		t.Fatalf("expected coordinationWaves persisted in gateway_state.json, got %s", string(rawState))
	}
	cleanup1()
	if err := gw1.Close(); err != nil {
		t.Fatal(err)
	}

	gw2 := openTestProjectGateway(t, solirHome, userHome)
	gw2.asyncMu.Lock()
	activeAfterRestart := len(gw2.ledger.ActiveWaves)
	wakeups := append([]orchestration.Wake(nil), gw2.ledger.Pending[mainID]...)
	gw2.asyncMu.Unlock()
	if activeAfterRestart != 0 {
		t.Fatalf("expected activeWaves reconciled empty on restart, got %d", activeAfterRestart)
	}
	if gotStatus := gw2.sessionStatus(child.GetId()); gotStatus != "interrupted" {
		t.Fatalf("expected pending thread status interrupted, got %q", gotStatus)
	}
	if len(wakeups) != 1 || wakeups[0].WaveID != "wave-crash-1" || wakeups[0].Reason != "recovered" {
		t.Fatalf("expected single recovered pending wakeup, got %+v", wakeups)
	}
	events, err := gw2.cfg.Sessions.Replay(mainID, 0)
	if err != nil {
		t.Fatal(err)
	}
	foundNotice := false
	for _, ev := range events {
		if strings.Contains(string(ev.Payload), "Recovered interrupted coordination wave wave-crash-1") {
			foundNotice = true
			break
		}
	}
	if !foundNotice {
		t.Fatal("expected recovery notice recorded in Main Chat session log")
	}
	if err := gw2.Close(); err != nil {
		t.Fatal(err)
	}

	gw3 := openTestProjectGateway(t, solirHome, userHome)
	defer func() { _ = gw3.Close() }()
	gw3.asyncMu.Lock()
	wakeupsThird := len(gw3.ledger.Pending[mainID])
	gw3.asyncMu.Unlock()
	if wakeupsThird != 1 {
		t.Fatalf("expected recovery to remain idempotent on second restart, got %d queued wakeups", wakeupsThird)
	}
}

func replyReverseApprovalFromPipe(
	t *testing.T,
	clientPipe net.Conn,
	devPriv ed25519.PrivateKey,
	devPubHex string,
	onPending func(),
) {
	t.Helper()
	for {
		kind, body, err := bus.DecodeFrame(clientPipe)
		if err != nil {
			t.Fatalf("decode frame waiting approval request: %v", err)
		}
		if kind != bus.FrameKindRPCReq {
			continue
		}
		var kReq clefpb.RpcRequest
		if err := proto.Unmarshal(body, &kReq); err != nil {
			t.Fatal(err)
		}
		if kReq.GetOp() != clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST {
			continue
		}
		var apReq clefpb.ApprovalRequest
		if err := proto.Unmarshal(kReq.GetPayload(), &apReq); err != nil {
			t.Fatal(err)
		}
		onPending()

		msg := auth.ApprovalSignMessage(apReq.GetChallengeHash(), apReq.GetNonce(), "once")
		sigHex := hex.EncodeToString(ed25519.Sign(devPriv, msg))
		replyBytes, err := proto.Marshal(&clefpb.ApprovalReply{
			ApprovalId:   apReq.GetApprovalId(),
			GrantScope:   clefpb.GrantScope_GRANT_SCOPE_ONCE,
			PublicKeyHex: devPubHex,
			SignatureHex: sigHex,
			Actor:        "Test Approval",
		})
		if err != nil {
			t.Fatal(err)
		}
		resBytes, err := proto.Marshal(&clefpb.RpcResponse{
			ReqId:   kReq.GetReqId(),
			Ok:      true,
			Payload: replyBytes,
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := bus.EncodeFrame(clientPipe, bus.FrameKindRPCRes, resBytes); err != nil {
			t.Fatal(err)
		}
		return
	}
}

func TestCoordinationWaveChildApprovalBubbling(t *testing.T) {
	env := newWaveTestEnv(t)

	var child clefpb.Session
	callGatewayTestRPC(t, env.clientPipe, "child-ap", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:           "ApprovalThread",
		ProjectId:       env.project.GetId(),
		ParentSessionId: env.mainID,
		ToolId:          "claude",
	}, &child)

	endRun := env.gw.beginSessionRun(child.GetId(), "run-child-1")
	defer endRun()
	apErrCh := make(chan error, 1)
	go func() {
		apCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _, apErr := env.gw.RequestApproval(apCtx, nil, &clefpb.ApprovalRequest{
			ApprovalId:     "ap-child-1",
			RunId:          "run-child-1",
			SessionId:      child.GetId(),
			ProjectId:      env.project.GetId(),
			Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
			RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_HIGH,
			TargetResource: "git push",
			ImpactScope:    "Push feature branch",
		})
		apErrCh <- apErr
	}()

	replyReverseApprovalFromPipe(t, env.clientPipe, env.devPriv, env.devPubHex, func() {
		snap := env.gw.sessionSnapshot(child.GetId())
		if snap == nil || !snap.GetPendingApproval() {
			t.Fatalf("expected child PendingApproval=true while pending, got %+v", snap)
		}
		if st := env.gw.sessionStatus(child.GetId()); st != "waiting_approval" {
			t.Fatalf("expected child run status waiting_approval, got %q", st)
		}
		events, err := env.gw.cfg.Sessions.Replay(env.mainID, 0)
		if err != nil {
			t.Fatal(err)
		}
		foundParentNotice := false
		for _, ev := range events {
			if strings.Contains(string(ev.Payload), "requires approval: Push feature branch") {
				foundParentNotice = true
				break
			}
		}
		if !foundParentNotice {
			t.Fatal("expected parent Main Chat approval bubble notice while child approval is pending")
		}
	})

	if apErr := <-apErrCh; apErr != nil {
		t.Fatalf("RequestApproval failed: %v", apErr)
	}
	snapAfter := env.gw.sessionSnapshot(child.GetId())
	if snapAfter == nil || snapAfter.GetPendingApproval() {
		t.Fatalf("expected child PendingApproval cleared after approval, got %+v", snapAfter)
	}
	if stAfter := env.gw.sessionStatus(child.GetId()); stAfter != "running" {
		t.Fatalf("expected child run status restored to running, got %q", stAfter)
	}
}

func TestCoordinationWaveDispatchDefaultsToAsyncAndPreservesPreferences(t *testing.T) {
	env := newWaveTestEnv(t)
	childStarted := make(chan struct{}, 1)
	releaseChild := make(chan struct{})
	type capturedTurn struct {
		toolID string
		model  string
		effort string
		prompt string
	}
	childTurns := make(chan capturedTurn, 1)
	wakeupTurns := make(chan capturedTurn, 1)
	initialMainDone := make(chan struct{}, 1)

	env.gw.toolExecHook = func(_ context.Context, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		sessionID := sendReq.GetSessionId()
		toolID := sendReq.GetToolId()
		prompt := sendReq.GetPrompt()
		if sessionID == env.mainID {
			if strings.Contains(prompt, "analyze project") {
				initialMainDone <- struct{}{}
				return parsedCLIOutput{Text: "Dispatched"}, nil
			}
			wakeupTurns <- capturedTurn{
				toolID: toolID,
				model:  sendReq.GetModel(),
				effort: sendReq.GetEffort(),
				prompt: prompt,
			}
			return parsedCLIOutput{Text: "Synthesized"}, nil
		}
		childTurns <- capturedTurn{
			toolID: toolID,
			model:  sendReq.GetModel(),
			effort: sendReq.GetEffort(),
			prompt: prompt,
		}
		childStarted <- struct{}{}
		<-releaseChild
		return parsedCLIOutput{Text: "Child finished"}, nil
	}

	var sendRes clefpb.SendPromptResponse
	callGatewayTestRPC(t, env.clientPipe, "main-pref", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: env.mainID,
		ToolId:    "agy",
		Model:     "gemini-4-neon",
		Effort:    "high",
		Prompt:    "analyze project",
	}, &sendRes)
	select {
	case <-initialMainDone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for initial main turn")
	}

	dispatched := postCoordinatorTool(t, env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title":  "AsyncDefault",
		"prompt": "inspect repository",
	})
	if dispatched["async"] != true || dispatched["auto_wakeup"] != true || dispatched["status"] != "running" {
		t.Fatalf("expected default async dispatch metadata, got %+v", dispatched)
	}
	if dispatched["worktree_mode"] != "direct" || dispatched["branch"] != "" || dispatched["worktree_path"] != "" {
		t.Fatalf("expected default direct mode without worktree/branch, got %+v", dispatched)
	}
	nextStep, _ := dispatched["next_step"].(string)
	if strings.TrimSpace(nextStep) == "" {
		t.Fatalf("expected non-empty next_step on async dispatch, got %+v", dispatched)
	}

	select {
	case <-childStarted:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for default-async child start")
	}
	childTurn := <-childTurns
	if childTurn.toolID != "agy" || childTurn.model != "gemini-4-neon" || childTurn.effort != "high" {
		t.Fatalf("expected child to inherit agy/gemini-4-neon/high, got %+v", childTurn)
	}
	close(releaseChild)

	var wakeupTurn capturedTurn
	select {
	case wakeupTurn = <-wakeupTurns:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for automatic wakeup turn")
	}
	if wakeupTurn.toolID != "agy" || wakeupTurn.model != "gemini-4-neon" || wakeupTurn.effort != "high" {
		t.Fatalf("expected wakeup to preserve agy/gemini-4-neon/high, got %+v", wakeupTurn)
	}
	if !strings.Contains(wakeupTurn.prompt, dispatched["thread_id"].(string)) {
		t.Fatalf("expected wakeup prompt to reference thread_id, got %s", wakeupTurn.prompt)
	}
	env.gw.asyncWG.Wait()
}

func TestTruncateOutputTailUTF8Safe(t *testing.T) {
	raw := "abc" + strings.Repeat("🚀", 40) + strings.Repeat("€", 40)
	for maxLen := 1; maxLen <= 32; maxLen++ {
		out := truncateOutputTail(raw, maxLen)
		if !utf8.ValidString(out) {
			t.Fatalf("truncateOutputTail(maxLen=%d) produced invalid UTF-8: %q", maxLen, out)
		}
		if !strings.HasPrefix(out, "...") {
			t.Fatalf("expected ellipsis prefix for maxLen=%d, got %q", maxLen, out)
		}
	}
}

func TestCoordinationWaveConcurrencyLimitAndMultiWaveIsolation(t *testing.T) {
	env := newWaveTestEnv(t)
	env.gw.maxThreadsPerWave = 2

	started := make(chan string, 4)
	releaseOne := make(chan struct{})
	releaseTwo := make(chan struct{})
	wakeupCh := make(chan string, 4)

	env.gw.toolExecHook = func(_ context.Context, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		sessionID := sendReq.GetSessionId()
		prompt := sendReq.GetPrompt()
		if sessionID == env.mainID {
			wakeupCh <- prompt
			return parsedCLIOutput{Text: "ok"}, nil
		}
		started <- prompt
		if strings.Contains(prompt, "task-one") {
			<-releaseOne
			return parsedCLIOutput{Text: "done-one"}, nil
		}
		<-releaseTwo
		return parsedCLIOutput{Text: "done-two"}, nil
	}

	d1 := postCoordinatorTool(t, env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title": "One", "prompt": "task-one", "wave_id": "wave-a", "wake_policy": "all_done", "wait": false,
	})
	d2 := postCoordinatorTool(t, env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title": "Two", "prompt": "task-two", "wake_policy": "each_done", "wait": false,
	})
	if d1["wave_id"] != "wave-a" || d2["wave_id"] == "" || d2["wave_id"] == "wave-a" {
		t.Fatalf("expected isolated waves for incompatible policies, got d1=%+v d2=%+v", d1, d2)
	}

	waitPromptChannel(t, started, "task-one start")
	waitPromptChannel(t, started, "task-two start")

	if _, err := callCoordToolDirect(env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title": "Three", "prompt": "task-three", "wait": false,
	}); err == nil {
		t.Fatal("expected concurrency limit error on 3rd active thread")
	}
	if count := len(env.gw.collectSessionThreads(context.Background(), env.project.GetId())); count != 2 {
		t.Fatalf("expected 0 orphan threads after limit rejection, got %d", count)
	}

	env.gw.asyncMu.Lock()
	waveA := env.gw.ledger.ActiveWaves["wave-a"]
	waveAPolicy := ""
	if waveA != nil {
		waveAPolicy = waveA.WakePolicy
	}
	env.gw.asyncMu.Unlock()
	if waveAPolicy != "all_done" {
		t.Fatalf("expected wave-a policy unchanged at all_done, got %q", waveAPolicy)
	}

	close(releaseTwo)
	w2 := waitPromptChannel(t, wakeupCh, "wave-two each_done wakeup")
	if !strings.Contains(w2, d2["thread_id"].(string)) || strings.Contains(w2, d1["thread_id"].(string)) {
		t.Fatalf("expected independent wakeup for d2 only, got %s", w2)
	}

	if _, err := callCoordToolDirect(env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_dispatch_thread", map[string]any{
		"title": "Conflict", "prompt": "task-conflict", "wave_id": "wave-a", "wake_policy": "each_done", "wait": false,
	}); err == nil {
		t.Fatal("expected policy mismatch error when joining locked wave-a")
	}
	if count := len(env.gw.collectSessionThreads(context.Background(), env.project.GetId())); count != 2 {
		t.Fatalf("expected 0 orphan threads after policy rejection, got %d", count)
	}

	close(releaseOne)
	w1 := waitPromptChannel(t, wakeupCh, "wave-a wakeup")
	if !strings.Contains(w1, d1["thread_id"].(string)) {
		t.Fatalf("expected wave-a wakeup for d1, got %s", w1)
	}

	env.gw.asyncWG.Wait()
	env.gw.asyncMu.Lock()
	remaining := len(env.gw.ledger.ActiveWaves)
	env.gw.asyncMu.Unlock()
	if remaining != 0 {
		t.Fatalf("expected activeWaves empty after both waves finish, got %d", remaining)
	}
}

func TestCoordinateDrainsOnceAfterFastWorker(t *testing.T) {
	env := newWaveTestEnv(t)
	g, parent, project := env.gw, env.mainID, env.project.GetId()
	const run = "dispatch-run"
	g.turnModes.Store(parent, "coordinate")
	end := g.beginSessionRun(parent, run)
	cfg, _, err := g.prepareCoordinatorForRun(parent)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := callCoordToolDirect(env.client, cfg.SocketPath, cfg.Token, project, parent, "project_list_threads", map[string]any{}); err != nil {
		t.Fatal(err)
	}
	if g.allowDispatchTool(parent, "solir_create_employee") || !g.allowDispatchTool(parent, "project_dispatch_thread") {
		t.Fatal("dispatch capability scope")
	}
	wake := make(chan string, 3)
	g.toolExecHook = func(_ context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.GetWorkspaceMode() != "read" {
			return parsedCLIOutput{}, errors.New("unexpected review access")
		}
		wake <- req.GetPrompt()
		return parsedCLIOutput{Text: "reviewed"}, nil
	}
	for _, id := range []string{"first", "second"} {
		registerFixtureSlot(t, g, project, parent, id, run, orchestration.WakePolicyAllDone)
		report := orchestration.Summary{ThreadID: id, RunID: "run-" + id, Status: "done"}
		completeFixtureSlot(t, g, project, parent, run, report)
		completeFixtureSlot(t, g, project, parent, run, report)
	}
	waves, _, _ := g.coordinationSnapshot().Persisted()
	if len(waves) != 1 || len(waves[0].Completed) != 2 || len(waves[0].Slots) != 0 {
		t.Fatalf("unexpected batch: %+v", waves)
	}
	end()
	if g.allowDispatchTool(parent, "project_dispatch_thread") {
		t.Fatal("dispatch after turn completed")
	}
	g.finishDispatch(parent, run)
	g.finishDispatch(parent, run)
	prompt := waitPromptChannel(t, wake, "review")
	g.asyncWG.Wait()
	if _, err := callCoordToolDirect(env.client, cfg.SocketPath, cfg.Token, project, parent, "project_list_threads", map[string]any{}); err == nil {
		t.Fatal("expired dispatch was accepted")
	}
	if len(wake) != 0 || !strings.Contains(prompt, "first") || !strings.Contains(prompt, "second") {
		t.Fatal(prompt)
	}
}

func TestVerificationLocalSubmissionStartsNewWaveBudget(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.asyncMu.Lock()
	g.ledger.Depths[env.mainID] = g.limitsFor(&g.ledger, env.project.Id).Waves
	g.ledger.Depths["other"] = 1
	g.asyncMu.Unlock()
	var res clefpb.SendPromptResponse
	callGatewayTestRPC(t, env.clientPipe, "new-budget", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{SessionId: env.mainID, WorkspaceMode: "coordinate", ToolId: "claude", Prompt: "Review source"}, &res)
	g.asyncWG.Wait()
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	if g.ledger.Depths[env.mainID] != 0 || g.ledger.Depths["other"] != 1 {
		t.Fatal("new submission did not reset only its own budget")
	}
}
