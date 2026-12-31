package clef

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestProjectKnowledgeRPCsAndChildThreadRoleIsolation(t *testing.T) {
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
		Name: "KnowledgeProj", Dir: repoDir, CoordinatorTool: "agy",
	}, &proj)
	mainID := proj.GetMainSessionId()

	var child clefpb.Session
	callGatewayTestRPC(t, clientPipe, "create-child", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title: "AuditThread", ProjectId: proj.GetId(), ParentSessionId: mainID, ToolId: "agy",
	}, &child)

	coordCfg, _, err := gw.prepareCoordinatorForRun(child.GetId())
	if err != nil {
		t.Fatalf("prepareCoordinatorForRun child failed: %v", err)
	}
	if coordCfg.IsMainChat || coordCfg.SocketPath == "" {
		t.Fatalf("expected non-main coordinator config with UDS socket, got %+v", coordCfg)
	}

	agyPrompt := buildCoordinatorPromptForCLI("agy", coordCfg)
	if strings.Contains(agyPrompt, "project_dispatch_thread") || !strings.Contains(agyPrompt, "project_artifact_write") {
		t.Fatalf("unexpected child agy coordinator prompt: %q", agyPrompt)
	}

	client := newUnixCoordClient(coordCfg.SocketPath)
	t.Cleanup(client.CloseIdleConnections)
	checkProjectInputs(t, gw, clientPipe, client, coordCfg, &child)

	toolsReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "http://unix/tools", nil)
	if err != nil {
		t.Fatal(err)
	}
	toolsReq.Header.Set("Authorization", "Bearer "+coordCfg.Token)
	toolsReq.Header.Set("X-Solir-Session-Id", child.GetId())
	toolList := readCoordinatorTools(t, client, toolsReq)
	if len(toolList) != 5 {
		t.Fatalf("expected exactly 5 knowledge tools for child thread, got %d", len(toolList))
	}

	forbidBody, _ := json.Marshal(coordinatorToolCallReq{
		ID:    "forbid-1",
		Name:  "project_dispatch_thread",
		Input: json.RawMessage(`{"prompt":"nested"}`),
	})
	forbidReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://unix/tool", strings.NewReader(string(forbidBody)))
	if err != nil {
		t.Fatal(err)
	}
	forbidReq.Header.Set("Authorization", "Bearer "+coordCfg.Token)
	forbidReq.Header.Set("Content-Type", "application/json")
	forbidReq.Header.Set("X-Solir-Project-Id", proj.GetId())
	forbidReq.Header.Set("X-Solir-Session-Id", child.GetId())
	forbidStatus, forbidRaw := coordinatorResponse(t, client, forbidReq)
	if forbidStatus == http.StatusOK {
		t.Fatalf("expected child project_dispatch_thread to fail closed, body=%s", string(forbidRaw))
	}

	memOut := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), child.GetId(), "project_memory_write", map[string]any{
		"content": "Service entrypoint lives in cmd/solird/main.go",
		"mode":    "append",
	})
	if memOut["revision"] == "" {
		t.Fatalf("expected revision from project_memory_write, got %+v", memOut)
	}

	busCh, unsub := gw.cfg.Bus.Subscribe()
	defer unsub()

	artOut := postCoordinatorTool(t, client, coordCfg.SocketPath, coordCfg.Token, proj.GetId(), child.GetId(), "project_artifact_write", map[string]any{
		"path":    "reports/architecture.md",
		"title":   "Architecture Overview",
		"content": "# Overview\nClean single control plane.",
	})
	if artOut["path"] != "reports/architecture.md" || artOut["producerThreadId"] != child.GetId() {
		t.Fatalf("unexpected artifact output: %+v", artOut)
	}

	sawArtifactBlock := false
	for !sawArtifactBlock {
		select {
		case ev := <-busCh:
			if ev.DeltaOp == int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED) && ev.SessionID == child.GetId() {
				var blk clefpb.StreamBlock
				if pErr := proto.Unmarshal(ev.RawProto, &blk); pErr == nil && blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_ARTIFACT {
					sawArtifactBlock = blk.GetTitle() == "Architecture Overview" && blk.GetMeta().GetFilePath() == "reports/architecture.md"
				}
			}
		default:
			t.Fatalf("expected STREAM_BLOCK_KIND_ARTIFACT sync event for child session")
		}
	}

	var memResp clefpb.ProjectMemoryResponse
	callGatewayTestRPC(t, clientPipe, "mem-get", clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_GET, &clefpb.ProjectMemoryRequest{
		ProjectId: proj.GetId(),
	}, &memResp)
	if !strings.Contains(memResp.GetContent(), "cmd/solird/main.go") || !strings.Contains(memResp.GetContent(), "AuditThread") {
		t.Fatalf("unexpected persisted memory content: %q", memResp.GetContent())
	}

	var memUpdated clefpb.ProjectMemoryResponse
	callGatewayTestRPC(t, clientPipe, "mem-set", clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_SET, &clefpb.SetProjectMemoryRequest{
		ProjectId: proj.GetId(), Content: memResp.GetContent() + "\nUpdated note", ExpectedRevision: memResp.GetRevision(),
	}, &memUpdated)
	if !strings.Contains(memUpdated.GetContent(), "Updated note") {
		t.Fatalf("expected updated memory content, got %q", memUpdated.GetContent())
	}

	var listResp clefpb.ListProjectArtifactsResponse
	callGatewayTestRPC(t, clientPipe, "art-list", clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACTS_LIST, &clefpb.ListProjectArtifactsRequest{
		ProjectId: proj.GetId(),
	}, &listResp)
	if len(listResp.GetArtifacts()) != 1 || listResp.GetArtifacts()[0].GetPath() != "reports/architecture.md" {
		t.Fatalf("unexpected artifact list: %+v", listResp.GetArtifacts())
	}

	var readResp clefpb.ReadProjectArtifactResponse
	callGatewayTestRPC(t, clientPipe, "art-read", clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACT_READ, &clefpb.ReadProjectArtifactRequest{
		ProjectId: proj.GetId(), Path: "reports/architecture.md",
	}, &readResp)
	if !strings.Contains(readResp.GetContent(), "Clean single control plane.") || readResp.GetTruncated() {
		t.Fatalf("unexpected artifact read response: %+v", &readResp)
	}

	nextMainCfg, _, err := gw.prepareCoordinatorForRun(mainID)
	if err != nil {
		t.Fatalf("prepareCoordinatorForRun main failed: %v", err)
	}
	if !strings.Contains(nextMainCfg.SystemPrompt, "[Project Memory]") || !strings.Contains(nextMainCfg.SystemPrompt, "reports/architecture.md") || !strings.Contains(nextMainCfg.SystemPrompt, "research/brief.md") {
		t.Fatalf("expected project knowledge prompt injection on subsequent run, got %q", nextMainCfg.SystemPrompt)
	}

	var afterDelete clefpb.ListProjectArtifactsResponse
	callGatewayTestRPC(t, clientPipe, "art-del", clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACT_DELETE, &clefpb.DeleteProjectArtifactRequest{
		ProjectId: proj.GetId(), Path: "reports/architecture.md",
	}, &afterDelete)
	if len(afterDelete.GetArtifacts()) != 0 {
		t.Fatalf("expected 0 artifacts after delete, got %+v", afterDelete.GetArtifacts())
	}
}

func assertCoordToolsCount(t *testing.T, client *http.Client, token, projectHdr, sessionHdr string, wantStatus, wantCount int) {
	t.Helper()
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "http://unix/tools", nil)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if projectHdr != "" {
		req.Header.Set("X-Solir-Project-Id", projectHdr)
	}
	if sessionHdr != "" {
		req.Header.Set("X-Solir-Session-Id", sessionHdr)
	}
	status, raw := coordinatorResponse(t, client, req)
	if status != wantStatus {
		t.Fatalf("GET /tools status=%d want=%d body=%s", status, wantStatus, string(raw))
	}
	if wantStatus != http.StatusOK {
		return
	}
	var list []map[string]any
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatal(err)
	}
	if len(list) != wantCount {
		t.Fatalf("GET /tools count=%d want=%d", len(list), wantCount)
	}
}

func assertCoordToolRejected(t *testing.T, client *http.Client, token, projectHdr, sessionHdr, toolName, inputJSON string, wantStatus int) {
	t.Helper()
	body, _ := json.Marshal(coordinatorToolCallReq{
		ID:    "sec-" + toolName,
		Name:  toolName,
		Input: json.RawMessage(inputJSON),
	})
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://unix/tool", strings.NewReader(string(body)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	if projectHdr != "" {
		req.Header.Set("X-Solir-Project-Id", projectHdr)
	}
	if sessionHdr != "" {
		req.Header.Set("X-Solir-Session-Id", sessionHdr)
	}
	status, raw := coordinatorResponse(t, client, req)
	if status != wantStatus {
		t.Fatalf("POST /tool %s status=%d want=%d body=%s", toolName, status, wantStatus, string(raw))
	}
}

func TestCoordinatorTokenSessionBindingAndFailClosedScope(t *testing.T) {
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
	callGatewayTestRPC(t, clientPipe, "sec-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "SecProj", Dir: repoDir, CoordinatorTool: "agy",
	}, &proj)
	mainID := proj.GetMainSessionId()

	var child clefpb.Session
	callGatewayTestRPC(t, clientPipe, "sec-child", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title: "SecChild", ProjectId: proj.GetId(), ParentSessionId: mainID, ToolId: "agy",
	}, &child)

	mainCfg, _, err := gw.prepareCoordinatorForRun(mainID)
	if err != nil {
		t.Fatal(err)
	}
	childCfg, _, err := gw.prepareCoordinatorForRun(child.GetId())
	if err != nil {
		t.Fatal(err)
	}
	if childCfg.Token == mainCfg.Token || childCfg.Token == gw.coordinatorToken() {
		t.Fatal("expected distinct session-bound capability tokens")
	}

	client := newUnixCoordClient(childCfg.SocketPath)
	t.Cleanup(client.CloseIdleConnections)

	assertCoordToolsCount(t, client, gw.coordinatorToken(), proj.GetId(), mainID, http.StatusUnauthorized, 0)
	assertCoordToolsCount(t, client, childCfg.Token, "", "", http.StatusOK, 5)
	assertCoordToolsCount(t, client, childCfg.Token, proj.GetId(), mainID, http.StatusForbidden, 0)
	assertCoordToolsCount(t, client, childCfg.Token, "proj-other", child.GetId(), http.StatusForbidden, 0)

	assertCoordToolRejected(t, client, childCfg.Token, "", "", "project_dispatch_thread", `{"prompt":"escalate"}`, http.StatusBadRequest)
	assertCoordToolRejected(t, client, childCfg.Token, "", "", "project_merge_thread", `{"thread_id":"`+child.GetId()+`"}`, http.StatusBadRequest)
	assertCoordToolRejected(t, client, childCfg.Token, proj.GetId(), mainID, "project_dispatch_thread", `{"prompt":"spoof"}`, http.StatusForbidden)
	assertCoordToolRejected(t, client, childCfg.Token, "proj-other", child.GetId(), "project_memory_read", `{}`, http.StatusForbidden)

	if err := gw.authorizeCoordinatorSessionScope(proj.GetId(), "", "project_dispatch_thread"); err == nil {
		t.Fatal("expected empty session_id to fail closed")
	}
}

func checkProjectInputs(t *testing.T, g *Gateway, conn net.Conn, client *http.Client, cfg coordRunConfig, child *clefpb.Session) {
	t.Helper()
	const op = clefpb.ClefOp_CLEF_OP_PROJECT_INPUTS
	peer := PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: strings.Repeat("a", 64)}
	if _, _, _, allowed := AuthorizeOp(peer, op); allowed {
		t.Fatal("a paired peer could replace local project inputs")
	}
	call := func(key string, req *clefpb.ProjectInputsRequest) *clefpb.ProjectInputsResponse {
		req.ProjectId = child.ProjectId
		var out clefpb.ProjectInputsResponse
		callGatewayTestRPC(t, conn, key, op, req, &out)
		if out.ProjectId != child.ProjectId {
			t.Fatal("input response changed project")
		}
		return &out
	}
	const path = "research/brief.md"
	put := func(key, content, expected string) *clefpb.ProjectInput {
		plan := call(key+"-prepare", &clefpb.ProjectInputsRequest{
			Action: clefpb.ProjectInputsRequest_ACTION_PREPARE,
			Files:  []*clefpb.ProjectInput{{Path: path, Size: int64(len(content)), Revision: expected}},
		})
		call(key+"-append", &clefpb.ProjectInputsRequest{
			Action: clefpb.ProjectInputsRequest_ACTION_APPEND, Batch: plan.Batch, Content: []byte(content),
		})
		published := call(key+"-publish", &clefpb.ProjectInputsRequest{Action: clefpb.ProjectInputsRequest_ACTION_PUBLISH, Batch: plan.Batch})
		if len(published.Files) != 1 || published.Files[0].Revision == "" {
			t.Fatalf("unexpected manifest: %v", published.Files)
		}
		return published.Files[0]
	}
	item := put("initial", "First brief", "")
	page := call("preview", &clefpb.ProjectInputsRequest{Action: clefpb.ProjectInputsRequest_ACTION_READ, Files: []*clefpb.ProjectInput{item}})
	if page.Preview != "First brief" {
		t.Fatalf("reading project copy: %s", page.Preview)
	}
	body := map[string]any{"scope": "inputs", "path": path, "revision": item.Revision}
	reply := postCoordinatorTool(t, client, cfg.SocketPath, cfg.Token, child.ProjectId, child.Id, "project_artifact_read", body)
	if reply["content"] != page.Preview {
		t.Fatalf("worker did not see the same revision: %+v", reply)
	}
	put("replace", "Updated brief", item.Revision)
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.coordProjectFiles(child.ProjectId, "project_artifact_read", raw); err == nil {
		t.Fatal("old revision returned new content")
	}
	if _, err := g.coordWriteProjectArtifact(child.ProjectId, child.Id, raw); err == nil {
		t.Fatal("worker overwrote input")
	}
}
