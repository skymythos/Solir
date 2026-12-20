package clef

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestGatePersistenceExplicitThreadAndSearch(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "dag-repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	clientPipe := openGatewayStreamForTest(t, gw)

	gw.toolExecHook = func(_ context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.GetPrompt() != "build step a" {
			t.Error("unexpected implicit turn")
		}
		return parsedCLIOutput{Text: "finished step a zstd-marker"}, nil
	}
	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "p-create", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name:            "DAGRepo",
		Dir:             repoDir,
		CoordinatorTool: "claude",
	}, &proj)
	mainSess := gw.sessionSnapshot(proj.GetMainSessionId())
	if mainSess == nil || strings.TrimSpace(mainSess.GetBaseCommit()) == "" {
		t.Fatalf("expected opProjectCreate to populate BaseCommit on main session, got %+v", mainSess)
	}

	var gate clefpb.DecisionGate
	callGatewayTestRPC(t, clientPipe, "g-create", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_CREATE, &clefpb.DagGateCreateRequest{
		ProjectId: proj.GetId(),
		GateId:    "gate-release",
		Title:     "Approve Release",
		Prompt:    "Approve step b rollout?",
	}, &gate)
	if gate.GetId() != "gate-release" || gate.GetResolved() {
		t.Fatalf("unexpected created gate: %+v", &gate)
	}

	res := callPipeRPC(t, clientPipe, "dispatch", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH, &clefpb.DagDispatchRequest{ProjectId: proj.GetId(), TaskId: "task-b", Title: "Step B", Prompt: "verify step b", GateId: "gate-release"})
	if res.GetOk() {
		t.Fatal("unexpected automatic dispatch")
	}
	var resolvedGate clefpb.DecisionGate
	callGatewayTestRPC(t, clientPipe, "g-resolve", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_RESOLVE, &clefpb.DagGateResolveRequest{
		ProjectId: proj.GetId(),
		GateId:    "gate-release",
		Approved:  true,
	}, &resolvedGate)
	if !resolvedGate.GetResolved() || !resolvedGate.GetApproved() {
		t.Fatalf("expected gate approved, got %+v", &resolvedGate)
	}

	taskASessID := prepareTestThread(t, gw, clientPipe, proj.GetId(), "claude").GetId()
	var receipt clefpb.SendPromptResponse
	callGatewayTestRPC(t, clientPipe, "direct", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{SessionId: taskASessID, Prompt: "build step a", WorkspaceMode: "write"}, &receipt)
	gw.asyncWG.Wait()
	var searchResp clefpb.SessionSearchResponse
	callGatewayTestRPC(t, clientPipe, "s-search", clefpb.ClefOp_CLEF_OP_SESSION_SEARCH, &clefpb.SessionSearchRequest{
		Query: "zstd marker",
		Limit: 10,
	}, &searchResp)
	if len(searchResp.GetHits()) == 0 || searchResp.GetHits()[0].GetSessionId() != taskASessID {
		t.Fatalf("expected CLEF_OP_SESSION_SEARCH to find task-a session %q, got %+v", taskASessID, searchResp.GetHits())
	}

	var queueRes clefpb.SessionQueueListResponse
	callGatewayTestRPC(t, clientPipe, "q-enq", clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, &clefpb.SessionQueueUpsertRequest{
		SessionId: proj.GetMainSessionId(),
		Mutation:  clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE,
		Prompt:    "persisted queued follow-up",
	}, &queueRes)

	if _, _, err := gw.orch.DispatchTask(&clefpb.DagDispatchRequest{
		ProjectId: proj.GetId(),
		TaskId:    "task-stale-running",
		Title:     "Stale In-Flight",
		Prompt:    "interrupted by crash",
	}, "sess-stale", mainSess.GetBaseCommit(), false); err != nil {
		t.Fatal(err)
	}
	gw.savePersistedState()

	if err := gw.Close(); err != nil {
		t.Fatalf("close gw1: %v", err)
	}

	gw2 := openTestProjectGateway(t, solirHome, userHome)
	defer func() { _ = gw2.Close() }()

	restoredDAG := gw2.orch.GetDAG(proj.GetId())
	if len(restoredDAG.GetGates()) != 1 || !restoredDAG.GetGates()[0].GetApproved() {
		t.Fatalf("expected persisted gate across restart, got %+v", restoredDAG.GetGates())
	}
	foundStaleFailed := false

	for _, task := range restoredDAG.GetTasks() {
		if task.GetId() == "task-stale-running" && task.GetStatus() == clefpb.DagTaskStatus_DAG_TASK_STATUS_FAILED {
			foundStaleFailed = true
		}
		if task.GetId() == "task-b" {
			t.Fatal("rejected task persisted")
		}
	}
	if !foundStaleFailed {
		t.Fatalf("expected stale RUNNING task downgraded to FAILED after restart, got %+v", restoredDAG.GetTasks())
	}
	restoredQueue := gw2.orch.ListQueue(proj.GetMainSessionId())
	if len(restoredQueue) != 1 || restoredQueue[0].GetPrompt() != "persisted queued follow-up" {
		t.Fatalf("expected persisted session queue across restart, got %+v", restoredQueue)
	}

	if err := os.WriteFile(filepath.Join(repoDir, "drift.txt"), []byte("new commit\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	runGitForTest(t, repoDir, "add", "drift.txt")
	runGitForTest(t, repoDir, "commit", "-m", "advance head")
	_, drifted := gw2.detectProjectWorktreeDrift(context.Background(), proj.GetId())
	if !drifted {
		t.Fatalf("expected detectProjectWorktreeDrift to detect new commit after opProjectCreate")
	}

	remotePeer := PeerContext{
		Principal:       auth.Principal{Kind: "paired", Name: "Paired Mobile"},
		DevicePubKeyHex: strings.Repeat("d", 64),
		Transport:       "iroh-p2p",
	}
	remoteConn, stopRemote := startPeerPipe(t, gw2, remotePeer)
	defer stopRemote()
	denied := callPipeRPC(t, remoteConn, "rem-gate-create", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_CREATE, &clefpb.DagGateCreateRequest{
		ProjectId: proj.GetId(),
		GateId:    "gate-remote",
	})
	if denied.GetOk() || denied.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
		t.Fatalf("expected remote mobile denied on ORCHESTRATION_GATE_CREATE, got %+v", denied)
	}
	allowedSearch := callPipeRPC(t, remoteConn, "rem-search", clefpb.ClefOp_CLEF_OP_SESSION_SEARCH, &clefpb.SessionSearchRequest{
		Query: "zstd",
	})
	if !allowedSearch.GetOk() {
		t.Fatalf("expected paired mobile allowed on SESSION_SEARCH, got %+v", allowedSearch)
	}
	var remSearchOut clefpb.SessionSearchResponse
	if err := proto.Unmarshal(allowedSearch.GetPayload(), &remSearchOut); err != nil {
		t.Fatal(err)
	}
}

func runGitForTest(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
	}
}
