package clef

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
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
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func newUnixCoordClient(sockPath string) *http.Client {
	return &http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sockPath)
			},
		},
	}
}

func postCoordinatorTool(
	t *testing.T,
	client *http.Client,
	sockPath, tok, projectID, sessionID, name string,
	input any,
) map[string]any {
	t.Helper()
	rawIn, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(coordinatorToolCallReq{
		ID:    "call-" + name,
		Name:  name,
		Input: rawIn,
	})
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://unix/tool", strings.NewReader(string(body)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Solir-Project-Id", projectID)
	req.Header.Set("X-Solir-Session-Id", sessionID)
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("POST /tool %s: %v", name, err)
	}
	defer func() {
		if closeErr := resp.Body.Close(); closeErr != nil {
			t.Logf("close body: %v", closeErr)
		}
	}()
	rawResp, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST /tool %s status %d: %s", name, resp.StatusCode, string(rawResp))
	}
	var toolRes struct {
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := json.Unmarshal(rawResp, &toolRes); err != nil {
		t.Fatal(err)
	}
	if len(toolRes.Content) == 0 {
		t.Fatalf("empty tool content for %s", name)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(toolRes.Content[0].Text), &out); err != nil {
		return map[string]any{"raw": toolRes.Content[0].Text}
	}
	return out
}

func TestGatewayCoordinatorUDSBridgeAndParallelThreads(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if closeErr := gw.Close(); closeErr != nil {
			t.Logf("gw close: %v", closeErr)
		}
	})

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{Transport: "unix-socket"})
	}()
	t.Cleanup(func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	})

	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "create-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "CoordProj", Dir: repoDir, CoordinatorTool: "claude",
	}, &proj)
	mainID := proj.GetMainSessionId()

	var quickSess clefpb.Session
	callGatewayTestRPC(t, clientPipe, "create-quick", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title: "Quick", ToolId: "claude",
	}, &quickSess)

	quickCfg, quickMCP, quickErr := gw.prepareCoordinatorForRun(quickSess.GetId())
	if quickErr != nil || !quickCfg.IsGeneralChat || quickCfg.IsMainChat || quickCfg.ProjectID != workspaceScopeProjectID || len(quickMCP) == 0 {
		t.Fatalf("expected general-chat workspace bridge for quick chat, got cfg=%+v mcp=%+v err=%v", quickCfg, quickMCP, quickErr)
	}
	quickClient := newUnixCoordClient(quickCfg.SocketPath)
	t.Cleanup(quickClient.CloseIdleConnections)
	quickToolsReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "http://unix/tools", nil)
	if err != nil {
		t.Fatal(err)
	}
	quickToolsReq.Header.Set("Authorization", "Bearer "+quickCfg.Token)
	quickToolsReq.Header.Set("X-Solir-Session-Id", quickSess.GetId())
	quickToolsRes, err := quickClient.Do(quickToolsReq)
	if err != nil {
		t.Fatal(err)
	}
	var quickTools []map[string]any
	if decErr := json.NewDecoder(quickToolsRes.Body).Decode(&quickTools); decErr != nil {
		t.Fatal(decErr)
	}
	if closeErr := quickToolsRes.Body.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if len(quickTools) != 7 {
		t.Fatalf("expected 7 general-chat tools, got %d", len(quickTools))
	}
	for _, td := range quickTools {
		toolName, _ := td["name"].(string)
		if strings.HasPrefix(toolName, "project_") {
			t.Fatalf("general chat must not expose project tool %q", toolName)
		}
	}
	for _, forbiddenTool := range []string{"project_dispatch_thread", "project_memory_read"} {
		forbBody, _ := json.Marshal(coordinatorToolCallReq{ID: "forb-" + forbiddenTool, Name: forbiddenTool, Input: json.RawMessage(`{"prompt":"x"}`)})
		forbReq, reqErr := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://unix/tool", bytes.NewReader(forbBody))
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		forbReq.Header.Set("Authorization", "Bearer "+quickCfg.Token)
		forbReq.Header.Set("Content-Type", "application/json")
		forbReq.Header.Set("X-Solir-Project-Id", workspaceScopeProjectID)
		forbReq.Header.Set("X-Solir-Session-Id", quickSess.GetId())
		forbRes, doErr := quickClient.Do(forbReq)
		if doErr != nil {
			t.Fatal(doErr)
		}
		if closeErr := forbRes.Body.Close(); closeErr != nil {
			t.Fatal(closeErr)
		}
		if forbRes.StatusCode == http.StatusOK {
			t.Fatalf("expected general chat to reject %s", forbiddenTool)
		}
	}

	// Deterministic hook simulates sandboxed turns and edits inside child worktrees.
	var mu sync.Mutex
	mainBatchPrompts := make([]string, 0, 1)
	batchDone := make(chan struct{}, 1)
	twoThreadsStarted := make(chan struct{}, 2)
	releaseAsyncThreads := make(chan struct{})

	gw.toolExecHook = func(_ context.Context, sessionID, _ string, _ string, prompt string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		sess := gw.sessionSnapshot(sessionID)
		if sess != nil && sess.GetId() == mainID {
			mu.Lock()
			mainBatchPrompts = append(mainBatchPrompts, prompt)
			mu.Unlock()
			select {
			case batchDone <- struct{}{}:
			default:
			}
			return parsedCLIOutput{Text: "Batch synthesized"}, nil
		}
		if sess != nil && sess.GetWorktreePath() != "" {
			if strings.Contains(prompt, "async") {
				twoThreadsStarted <- struct{}{}
				<-releaseAsyncThreads
			}
			target := filepath.Join(sess.GetWorktreePath(), sess.GetId()+".txt")
			if err := os.WriteFile(target, []byte("from "+sess.GetId()+"\n"), 0o644); err != nil {
				return parsedCLIOutput{}, err
			}
		}
		return parsedCLIOutput{Text: "completed " + sessionID}, nil
	}

	coordCfg, coordMCP, err := gw.prepareCoordinatorForRun(mainID)
	if err != nil || coordCfg.SocketPath == "" || coordCfg.Token == "" || len(coordMCP) == 0 {
		t.Fatalf("expected coordinator config for main chat, got cfg=%+v mcp=%+v err=%v", coordCfg, coordMCP, err)
	}
	if _, statErr := os.Stat(coordCfg.SocketPath); statErr != nil {
		t.Fatalf("expected coordinator socket on disk: %v", statErr)
	}
	if !strings.Contains(gw.scrubber.ScrubString("leak="+coordCfg.Token), "[REDACTED]") {
		t.Fatalf("expected coordinator token to be registered in SecretScrubber")
	}

	client := newUnixCoordClient(coordCfg.SocketPath)
	t.Cleanup(client.CloseIdleConnections)

	var unauthErr error
	unauthReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "http://unix/tools", nil)
	if err != nil {
		t.Fatal(err)
	}
	unauthRes, unauthErr := client.Do(unauthReq)
	if unauthErr != nil {
		t.Fatal(unauthErr)
	}
	if closeErr := unauthRes.Body.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if unauthRes.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for missing bearer token, got %d", unauthRes.StatusCode)
	}

	// 2. Authorized GET /tools lists all 10 coordinator + knowledge tools for main chat.
	toolsReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "http://unix/tools", nil)
	if err != nil {
		t.Fatal(err)
	}
	toolsReq.Header.Set("Authorization", "Bearer "+coordCfg.Token)
	toolsReq.Header.Set("X-Solir-Session-Id", mainID)
	toolsRes, err := client.Do(toolsReq)
	if err != nil {
		t.Fatal(err)
	}
	var toolList []map[string]any
	if decErr := json.NewDecoder(toolsRes.Body).Decode(&toolList); decErr != nil {
		t.Fatal(decErr)
	}
	if closeErr := toolsRes.Body.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if len(toolList) != 20 {
		t.Fatalf("expected 20 coordinator + security + knowledge + workspace + a2ui tools, got %d", len(toolList))
	}

	// 3. Synchronous dispatch (wait=true) + child thread scoped to knowledge tools only.
	syncOut := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":        "Sync Task",
		"prompt":       "do sync work",
		"use_worktree": true,
		"wait":         true,
	})
	syncThreadID, _ := syncOut["thread_id"].(string)
	if syncThreadID == "" || syncOut["status"] != "done" || !strings.Contains(syncOut["output_tail"].(string), "completed") {
		t.Fatalf("unexpected sync dispatch result: %+v", syncOut)
	}
	childCfg, childMCP, childErr := gw.prepareCoordinatorForRun(syncThreadID)
	if childErr != nil || childCfg.SocketPath == "" || len(childMCP) == 0 || childCfg.IsMainChat {
		t.Fatalf("expected knowledge-only bridge for child thread: cfg=%+v mcp=%+v err=%v", childCfg, childMCP, childErr)
	}
	if strings.Contains(childCfg.SystemPrompt, "project_dispatch_thread") {
		t.Fatalf("child thread system prompt must not expose project_dispatch_thread")
	}
	for _, wsTool := range []string{"solir_create_employee", "solir_create_automation"} {
		childBody, _ := json.Marshal(coordinatorToolCallReq{ID: "child-" + wsTool, Name: wsTool, Input: json.RawMessage(`{"name":"X","prompt":"Y"}`)})
		childReq, reqErr := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://unix/tool", bytes.NewReader(childBody))
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		childReq.Header.Set("Authorization", "Bearer "+childCfg.Token)
		childReq.Header.Set("Content-Type", "application/json")
		childReq.Header.Set("X-Solir-Project-Id", proj.GetId())
		childReq.Header.Set("X-Solir-Session-Id", syncThreadID)
		childRes, doErr := client.Do(childReq)
		if doErr != nil {
			t.Fatal(doErr)
		}
		if closeErr := childRes.Body.Close(); closeErr != nil {
			t.Fatal(closeErr)
		}
		if childRes.StatusCode == http.StatusOK {
			t.Fatalf("expected child thread to reject %s", wsTool)
		}
	}

	// Inspect, list, stop, & merge sync thread via coordinator tools.
	inspected := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_inspect_thread", map[string]any{
		"thread_id": syncThreadID,
	})
	if inspected["thread_id"] != syncThreadID || inspected["diff_summary"] == "" {
		t.Fatalf("expected diff_summary on inspected thread, got %+v", inspected)
	}

	listReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://unix/tool", strings.NewReader(`{"id":"lst","name":"project_list_threads","input":{}}`))
	if err != nil {
		t.Fatal(err)
	}
	listReq.Header.Set("Authorization", "Bearer "+coordCfg.Token)
	listReq.Header.Set("Content-Type", "application/json")
	listReq.Header.Set("X-Solir-Project-Id", proj.GetId())
	listRes, err := client.Do(listReq)
	if err != nil {
		t.Fatal(err)
	}
	if listRes.StatusCode != http.StatusOK {
		t.Fatalf("project_list_threads status=%d", listRes.StatusCode)
	}
	if closeErr := listRes.Body.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}

	// Cross-project thread inspect must fail.
	badReqBody, _ := json.Marshal(coordinatorToolCallReq{ID: "x", Name: "project_inspect_thread", Input: json.RawMessage(`{"thread_id":"` + syncThreadID + `"}`)})
	badReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://unix/tool", strings.NewReader(string(badReqBody)))
	if err != nil {
		t.Fatal(err)
	}
	badReq.Header.Set("Authorization", "Bearer "+coordCfg.Token)
	badReq.Header.Set("Content-Type", "application/json")
	badReq.Header.Set("X-Solir-Project-Id", "proj-other")
	badRes, err := client.Do(badReq)
	if err != nil {
		t.Fatal(err)
	}
	if closeErr := badRes.Body.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if badRes.StatusCode == http.StatusOK {
		t.Fatalf("expected cross-project inspect to be rejected")
	}

	gw.stateMu.Lock()
	gw.permissionMode = clefpb.PermissionMode_PERMISSION_MODE_AUTO
	gw.stateMu.Unlock()

	merged := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_merge_thread", map[string]any{
		"thread_id":        syncThreadID,
		"cleanup_worktree": true,
	})
	if merged["merged"] != true {
		t.Fatalf("expected sync thread merge=true, got %+v", merged)
	}

	gw.stateMu.Lock()
	gw.permissionMode = clefpb.PermissionMode_PERMISSION_MODE_STANDARD
	gw.stateMu.Unlock()

	stopped := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_stop_thread", map[string]any{
		"thread_id": syncThreadID,
	})
	if stopped["status"] != "stopped" {
		t.Fatalf("expected stopped status, got %+v", stopped)
	}

	// 4. Async parallel fan-out (wait=false x 2) -> barrier callback executes ONCE.
	busCh, unsub := gw.cfg.Bus.Subscribe()
	defer unsub()

	a1 := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":        "Async A",
		"prompt":       "async task A",
		"use_worktree": true,
		"wait":         false,
	})
	a2 := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":        "Async B",
		"prompt":       "async task B",
		"use_worktree": true,
		"wait":         false,
	})
	if a1["async"] != true || a2["async"] != true {
		t.Fatalf("expected async=true for both threads: %+v %+v", a1, a2)
	}

	<-twoThreadsStarted
	<-twoThreadsStarted
	close(releaseAsyncThreads)

	select {
	case <-batchDone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Main Chat batch-barrier callback")
	}

	mu.Lock()
	if len(mainBatchPrompts) != 1 {
		t.Fatalf("expected exactly 1 Main Chat batch callback turn, got %d", len(mainBatchPrompts))
	}
	if !strings.Contains(mainBatchPrompts[0], a1["thread_id"].(string)) || !strings.Contains(mainBatchPrompts[0], a2["thread_id"].(string)) {
		t.Fatalf("expected batch prompt to contain both thread IDs, got %q", mainBatchPrompts[0])
	}
	mu.Unlock()

	// Verify both STREAM_BLOCK_KIND_NOTICE events were published for Main Chat.
	noticeCount := 0
	for {
		select {
		case ev := <-busCh:
			if ev.DeltaOp == int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED) && ev.SessionID == mainID {
				var blk clefpb.StreamBlock
				if pErr := proto.Unmarshal(ev.RawProto, &blk); pErr == nil && blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE {
					noticeCount++
				}
			}
		default:
			goto doneReading
		}
	}
doneReading:
	if noticeCount < 2 {
		t.Fatalf("expected at least 2 STREAM_BLOCK_KIND_NOTICE events on Main Chat, got %d", noticeCount)
	}

	// 5. InvokeCoordinatorTool end-to-end (coordinator-call bridge) & CLI prompt helper.
	var callBuf bytes.Buffer
	callErr := projects.InvokeCoordinatorTool(
		context.Background(),
		projects.CoordinatorMCPConfig{
			SocketPath: coordCfg.SocketPath,
			Token:      coordCfg.Token,
			ProjectID:  proj.GetId(),
			SessionID:  mainID,
		},
		"project_dispatch_thread",
		[]byte(`{"title":"CLI Bridge","prompt":"do bridge work","wait":true}`),
		&callBuf,
	)
	if callErr != nil || !strings.Contains(callBuf.String(), `"status": "done"`) {
		t.Fatalf("InvokeCoordinatorTool(project_dispatch_thread) failed: err=%v out=%q", callErr, callBuf.String())
	}
	var listBuf bytes.Buffer
	if listErr := projects.InvokeCoordinatorTool(
		context.Background(),
		projects.CoordinatorMCPConfig{
			SocketPath: coordCfg.SocketPath,
			Token:      coordCfg.Token,
			ProjectID:  proj.GetId(),
			SessionID:  mainID,
		},
		"project_list_threads",
		nil,
		&listBuf,
	); listErr != nil || !strings.Contains(listBuf.String(), "CLI Bridge") {
		t.Fatalf("InvokeCoordinatorTool(project_list_threads) failed: err=%v out=%q", listErr, listBuf.String())
	}
	if claudePrompt := buildCoordinatorPromptForCLI("claude", coordCfg); claudePrompt != coordinatorSystemPrompt {
		t.Fatalf("expected claude prompt unchanged, got %q", claudePrompt)
	}
	if !strings.Contains(coordinatorSystemPrompt, "Fast Path") ||
		!strings.Contains(coordinatorSystemPrompt, "Slow Path") ||
		!strings.Contains(coordinatorSystemPrompt, "strictly read-only repository sandbox") ||
		strings.Contains(coordinatorSystemPrompt, "only when parallel execution") ||
		strings.Contains(coordinatorSystemPrompt, "Handle small, single-file") {
		t.Fatalf("expected coordinatorSystemPrompt to enforce Fast/Slow Path autonomous routing, got %q", coordinatorSystemPrompt)
	}
	agyPrompt := buildCoordinatorPromptForCLI("agy", coordCfg)
	if !strings.Contains(agyPrompt, "coordinator-call") ||
		!strings.Contains(agyPrompt, coordCfg.SocketPath) ||
		!strings.Contains(agyPrompt, proj.GetId()) ||
		!strings.Contains(agyPrompt, mainID) ||
		!strings.Contains(agyPrompt, "--tool project_dispatch_thread") ||
		!strings.Contains(agyPrompt, `"use_worktree":false`) ||
		!strings.Contains(agyPrompt, `"wait":false`) ||
		!strings.Contains(agyPrompt, "invoke_subagent") ||
		strings.Contains(agyPrompt, "When the user asks to open") {
		t.Fatalf("unexpected agy coordinator prompt: %q", agyPrompt)
	}

	// 6. Gateway.Close() must remove the UDS socket file cleanly without leaking keep-alive conns.
	client.CloseIdleConnections()
	if closeErr := gw.Close(); closeErr != nil {
		t.Fatalf("gw.Close: %v", closeErr)
	}
	if _, statErr := os.Stat(coordCfg.SocketPath); !os.IsNotExist(statErr) {
		t.Fatalf("expected coordinator socket %q to be removed on Close, statErr=%v", coordCfg.SocketPath, statErr)
	}
}

func replyReverseApprovalWithScope(
	t *testing.T,
	clientPipe net.Conn,
	devPriv ed25519.PrivateKey,
	devPubHex string,
	scope clefpb.GrantScope,
	scopeLabel string,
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
		msg := auth.ApprovalSignMessage(apReq.GetChallengeHash(), apReq.GetNonce(), scopeLabel)
		sigHex := hex.EncodeToString(ed25519.Sign(devPriv, msg))
		replyBytes, err := proto.Marshal(&clefpb.ApprovalReply{
			ApprovalId:   apReq.GetApprovalId(),
			GrantScope:   scope,
			PublicKeyHex: devPubHex,
			SignatureHex: sigHex,
			Actor:        "Test Merge Approval",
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

func TestCoordinatorMergeStatusAndApprovalGates(t *testing.T) {
	env := newWaveTestEnv(t)

	var th clefpb.Session
	callGatewayTestRPC(t, env.clientPipe, "merge-child", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:           "MergeGateThread",
		ProjectId:       env.project.GetId(),
		ParentSessionId: env.mainID,
		ToolId:          "claude",
		UseWorktree:     true,
	}, &th)

	targetFile := filepath.Join(th.GetWorktreePath(), "gated.txt")
	if err := os.WriteFile(targetFile, []byte("gated change\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	for _, blockedStatus := range []string{"running", "waiting_approval", "failed", "stopped", "interrupted"} {
		env.gw.setSessionRunStatus(th.GetId(), blockedStatus)
		_, err := callCoordToolDirect(env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_merge_thread", map[string]any{
			"thread_id": th.GetId(),
		})
		if err == nil {
			t.Fatalf("expected project_merge_thread to reject status %q", blockedStatus)
		}
	}

	for _, activeStatus := range []string{"running", "waiting_approval"} {
		env.gw.setSessionRunStatus(th.GetId(), activeStatus)
		if _, err := env.gw.mergeSessionInternal(context.Background(), &clefpb.MergeSessionRequest{SessionId: th.GetId()}); err == nil {
			t.Fatalf("expected mergeSessionInternal to reject active status %q", activeStatus)
		}
	}

	env.gw.setSessionRunStatus(th.GetId(), "done")
	denyErrCh := make(chan error, 1)
	go func() {
		_, err := callCoordToolDirect(env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_merge_thread", map[string]any{
			"thread_id": th.GetId(),
		})
		denyErrCh <- err
	}()
	replyReverseApprovalWithScope(t, env.clientPipe, env.devPriv, env.devPubHex, clefpb.GrantScope_GRANT_SCOPE_DENY, "deny")
	if err := <-denyErrCh; err == nil {
		t.Fatal("expected merge to fail closed when approval is denied")
	}

	repoDir := filepath.Join(env.userHome, "repo")
	if _, statErr := os.Stat(filepath.Join(repoDir, "gated.txt")); !os.IsNotExist(statErr) {
		t.Fatalf("expected gated.txt not merged after denial, statErr=%v", statErr)
	}

	approveResCh := make(chan map[string]any, 1)
	approveErrCh := make(chan error, 1)
	go func() {
		res, err := callCoordToolDirect(env.client, env.coordCfg.SocketPath, env.coordCfg.Token, env.project.GetId(), env.mainID, "project_merge_thread", map[string]any{
			"thread_id":        th.GetId(),
			"cleanup_worktree": true,
		})
		approveResCh <- res
		approveErrCh <- err
	}()
	replyReverseApprovalWithScope(t, env.clientPipe, env.devPriv, env.devPubHex, clefpb.GrantScope_GRANT_SCOPE_ONCE, "once")
	if err := <-approveErrCh; err != nil {
		t.Fatalf("expected merge after approval to succeed, got: %v", err)
	}
	res := <-approveResCh
	if res["merged"] != true {
		t.Fatalf("expected merged=true after approval, got %+v", res)
	}
	got, err := os.ReadFile(filepath.Join(repoDir, "gated.txt"))
	if err != nil || strings.TrimSpace(string(got)) != "gated change" {
		t.Fatalf("expected gated.txt merged into main repo, got %q err=%v", string(got), err)
	}
}

func writeMockCLIBin(t *testing.T, dir, name string) string {
	t.Helper()
	bin := filepath.Join(dir, name)
	if err := os.WriteFile(bin, []byte("#!/bin/sh\necho ok\n"), 0o755); err != nil {
		t.Fatalf("write mock cli %s: %v", name, err)
	}
	return bin
}

func TestCoordinatorAdaptiveCLIDelegationAndModelRouting(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Logf("gw close: %v", err)
		}
	})

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{Transport: "unix-socket"})
	}()
	t.Cleanup(func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	})

	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "adaptive-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "AdaptiveProj", Dir: repoDir, CoordinatorTool: "agy",
	}, &proj)
	mainID := proj.GetMainSessionId()
	gw.setSessionRunPreference(mainID, "agy", "gemini-4-neon", "high")
	gw.syncSessionRuntimeSelection(mainID, "agy", "gemini-4-neon", "high")

	mockBinDir := filepath.Join(tmp, "bins")
	if err := os.MkdirAll(mockBinDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, cliID := range []string{"agy", "codex", "claude", "qwen"} {
		if err := gw.cfg.Tools.SetCustomPath(cliID, writeMockCLIBin(t, mockBinDir, cliID)); err != nil {
			t.Fatalf("SetCustomPath(%s): %v", cliID, err)
		}
	}

	coordCfg, _, err := gw.prepareCoordinatorForRun(mainID)
	if err != nil {
		t.Fatalf("prepareCoordinatorForRun: %v", err)
	}
	if !strings.Contains(coordCfg.SystemPrompt, "Available Thread Worker Runtimes") ||
		!strings.Contains(coordCfg.SystemPrompt, "- codex") ||
		!strings.Contains(coordCfg.SystemPrompt, "- qwen") ||
		!strings.Contains(coordCfg.SystemPrompt, "- claude") {
		t.Fatalf("expected installed worker runtimes in main coordinator prompt, got: %s", coordCfg.SystemPrompt)
	}

	client := newUnixCoordClient(coordCfg.SocketPath)
	t.Cleanup(client.CloseIdleConnections)

	if _, err := callCoordToolDirect(client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":  "Missing CLI",
		"prompt": "should fail closed",
		"cli":    "grok",
	}); err == nil {
		t.Fatalf("expected uninstalled cli grok to be rejected when toolExecHook is nil")
	}

	var mu sync.Mutex
	dispatchedReqs := make(map[string]*clefpb.SendPromptRequest)
	gw.toolExecHook = func(_ context.Context, sessionID, _ string, toolID string, _ string, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		mu.Lock()
		dispatchedReqs[sessionID] = proto.Clone(sendReq).(*clefpb.SendPromptRequest)
		mu.Unlock()
		return parsedCLIOutput{Text: "done via " + toolID}, nil
	}

	codexRes := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":  "Codex Mini Task",
		"prompt": "fix unit test",
		"cli":    "codex",
		"model":  "o4-mini",
		"effort": "low",
		"wait":   true,
	})
	codexID := codexRes["thread_id"].(string)
	if codexRes["cli"] != "codex" || codexRes["model"] != "o4-mini" || codexRes["effort"] != "low" {
		t.Fatalf("unexpected codex dispatch summary: %+v", codexRes)
	}

	qwenRes := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":  "Qwen Task",
		"prompt": "audit helper",
		"cli":    "qwen",
		"model":  "qwen3-coder-plus",
		"effort": "xhigh",
		"wait":   true,
	})
	qwenID := qwenRes["thread_id"].(string)
	if qwenRes["cli"] != "qwen" || qwenRes["model"] != "qwen3-coder-plus" || qwenRes["effort"] != nil {
		t.Fatalf("expected qwen without xhigh effort leak, got %+v", qwenRes)
	}

	claudeRes := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":  "Claude Default Task",
		"prompt": "review architecture",
		"cli":    "claude",
		"wait":   true,
	})
	claudeID := claudeRes["thread_id"].(string)
	if claudeRes["cli"] != "claude" || claudeRes["model"] != nil || claudeRes["effort"] != nil {
		t.Fatalf("expected claude without parent agy model/effort leak, got %+v", claudeRes)
	}

	inferredRes := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":  "Model Inferred Task",
		"prompt": "refactor package",
		"model":  "gpt-5.3-codex",
		"wait":   true,
	})
	inferredID := inferredRes["thread_id"].(string)
	if inferredRes["cli"] != "codex" || inferredRes["model"] != "gpt-5.3-codex" {
		t.Fatalf("expected inferred cli codex for gpt-5.3-codex, got %+v", inferredRes)
	}

	inheritedRes := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":  "Inherited Task",
		"prompt": "continue main thread context",
		"wait":   true,
	})
	inheritedID := inheritedRes["thread_id"].(string)
	if inheritedRes["cli"] != "agy" || inheritedRes["model"] != "gemini-4-neon" || inheritedRes["effort"] != "high" {
		t.Fatalf("expected inherited agy/gemini-4-neon/high, got %+v", inheritedRes)
	}

	mu.Lock()
	if got := dispatchedReqs[codexID]; got == nil || got.GetToolId() != "codex" || got.GetModel() != "o4-mini" || got.GetEffort() != "low" {
		t.Fatalf("unexpected codex SendPromptRequest: %+v", got)
	}
	if got := dispatchedReqs[claudeID]; got == nil || got.GetToolId() != "claude" || got.GetModel() != "" || got.GetEffort() != "" {
		t.Fatalf("unexpected claude SendPromptRequest: %+v", got)
	}
	if got := dispatchedReqs[inferredID]; got == nil || got.GetToolId() != "codex" || got.GetModel() != "gpt-5.3-codex" {
		t.Fatalf("unexpected inferred SendPromptRequest: %+v", got)
	}
	if got := dispatchedReqs[inheritedID]; got == nil || got.GetToolId() != "agy" || got.GetModel() != "gemini-4-neon" || got.GetEffort() != "high" {
		t.Fatalf("unexpected inherited SendPromptRequest: %+v", got)
	}
	mu.Unlock()

	inspected := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_inspect_thread", map[string]any{
		"thread_id": codexID,
	})
	if inspected["cli"] != "codex" || inspected["model"] != "o4-mini" || inspected["effort"] != "low" {
		t.Fatalf("unexpected project_inspect_thread payload: %+v", inspected)
	}

	childCfg, _, childErr := gw.prepareCoordinatorForRun(qwenID)
	if childErr != nil || strings.Contains(childCfg.SystemPrompt, "Available Thread Worker Runtimes") {
		t.Fatalf("child thread must not receive coordinator runtime catalog, err=%v", childErr)
	}

	var threadsResp clefpb.ListThreadsResponse
	callGatewayTestRPC(t, clientPipe, "list-adaptive-threads", clefpb.ClefOp_CLEF_OP_PROJECT_LIST_THREADS, &clefpb.ListThreadsRequest{
		ProjectId: proj.GetId(),
	}, &threadsResp)
	foundCodexThread := false
	for _, th := range threadsResp.GetThreads() {
		if th.GetId() == codexID {
			foundCodexThread = true
			if th.GetCli() != "codex" || th.GetModel() != "o4-mini" || th.GetEffort() != "low" {
				t.Fatalf("unexpected SessionThread fields: %+v", th)
			}
		}
	}
	if !foundCodexThread {
		t.Fatalf("expected codex thread %s in ListThreadsResponse", codexID)
	}

	gwReloaded := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if err := gwReloaded.Close(); err != nil {
			t.Logf("gwReloaded close: %v", err)
		}
	})
	reloadedCodex := gwReloaded.sessionSnapshot(codexID)
	if reloadedCodex == nil || reloadedCodex.GetToolId() != "codex" || reloadedCodex.GetModel() != "o4-mini" || reloadedCodex.GetEffort() != "low" {
		t.Fatalf("expected persisted codex model/effort after reload, got %+v", reloadedCodex)
	}
}

func setupThreadReuseGatewayTest(t *testing.T) (*Gateway, net.Conn, *clefpb.Project, string, *http.Client, coordRunConfig) {
	t.Helper()
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Logf("gw close: %v", err)
		}
	})
	gw.toolExecHook = func(_ context.Context, _ string, _ string, _ string, prompt string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "done: " + prompt}, nil
	}

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{Transport: "unix-socket"})
	}()
	t.Cleanup(func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	})

	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "reuse-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "ReuseProj", Dir: repoDir, CoordinatorTool: "claude",
	}, &proj)
	mainID := proj.GetMainSessionId()
	coordCfg, _, err := gw.prepareCoordinatorForRun(mainID)
	if err != nil {
		t.Fatalf("prepareCoordinatorForRun: %v", err)
	}
	client := newUnixCoordClient(coordCfg.SocketPath)
	t.Cleanup(client.CloseIdleConnections)
	return gw, clientPipe, &proj, mainID, client, coordCfg
}

func TestCoordinatorDispatchReusesExistingThreadAndInjectsThreadRoster(t *testing.T) {
	gw, _, proj, mainID, client, coordCfg := setupThreadReuseGatewayTest(t)

	initial := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":        "Architecture Audit",
		"prompt":       "analyze overall architecture",
		"use_worktree": false,
		"wait":         true,
	})
	initialID, _ := initial["thread_id"].(string)
	if initialID == "" || initial["status"] != "done" {
		t.Fatalf("unexpected initial dispatch output: %+v", initial)
	}

	nextCfg, _, err := gw.prepareCoordinatorForRun(mainID)
	if err != nil {
		t.Fatalf("prepareCoordinatorForRun after thread: %v", err)
	}
	if !strings.Contains(nextCfg.SystemPrompt, "Existing Project Threads") ||
		!strings.Contains(nextCfg.SystemPrompt, initialID) ||
		!strings.Contains(nextCfg.SystemPrompt, "Architecture Audit") {
		t.Fatalf("expected Existing Project Threads roster in main prompt, got: %s", nextCfg.SystemPrompt)
	}

	followup := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"thread_id":    initialID,
		"prompt":       "continue inspecting data layer",
		"use_worktree": false,
		"wait":         true,
	})
	if followup["thread_id"] != initialID || followup["status"] != "done" {
		t.Fatalf("expected follow-up to reuse %s, got %+v", initialID, followup)
	}
	if threads := gw.collectSessionThreads(context.Background(), proj.GetId()); len(threads) != 1 {
		t.Fatalf("expected exactly 1 child thread after reuse, got %d", len(threads))
	}
	events, err := gw.cfg.Sessions.Replay(initialID, 0)
	if err != nil {
		t.Fatalf("Replay(%s): %v", initialID, err)
	}
	var joined strings.Builder
	for _, ev := range events {
		joined.Write(ev.Payload)
	}
	if !strings.Contains(joined.String(), "analyze overall architecture") || !strings.Contains(joined.String(), "continue inspecting data layer") {
		t.Fatalf("expected both prompts recorded in reused thread %s, got %s", initialID, joined.String())
	}

	if _, err := callCoordToolDirect(client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"thread_id":    initialID,
		"prompt":       "edit code in readonly thread",
		"use_worktree": true,
		"wait":         true,
	}); err == nil {
		t.Fatalf("expected worktree escalation into read-only thread to fail closed")
	}
	if _, err := callCoordToolDirect(client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"thread_id": mainID,
		"prompt":    "dispatch into main",
		"wait":      true,
	}); err == nil {
		t.Fatalf("expected dispatching into main coordinator session to fail closed")
	}

	wt := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"title":        "Fix Auth",
		"prompt":       "implement auth fix",
		"use_worktree": true,
		"wait":         true,
	})
	wtID, _ := wt["thread_id"].(string)
	wtBranch, _ := wt["branch"].(string)
	if wtID == "" || wtBranch == "" {
		t.Fatalf("expected worktree thread and branch, got %+v", wt)
	}
	wtFollowup := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", map[string]any{
		"thread_id":    wtID,
		"prompt":       "add unit tests on same branch",
		"use_worktree": true,
		"wait":         true,
	})
	if wtFollowup["thread_id"] != wtID || wtFollowup["branch"] != wtBranch || wtFollowup["status"] != "done" {
		t.Fatalf("expected worktree follow-up to reuse %s on branch %s, got %+v", wtID, wtBranch, wtFollowup)
	}
}
