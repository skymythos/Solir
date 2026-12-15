package clef

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestDAGPersistenceAutoDispatchGateCreateWorktreeAndSearch(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "dag-repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	clientPipe := openGatewayStreamForTest(t, gw)

	var mu sync.Mutex
	executed := make([]string, 0, 2)
	taskADone := make(chan string, 1)
	taskBDone := make(chan string, 1)
	gw.toolExecHook = func(_ context.Context, sessionID, _, _, prompt string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		mu.Lock()
		executed = append(executed, prompt)
		mu.Unlock()
		if prompt == "build step a" {
			select {
			case taskADone <- sessionID:
			default:
			}
			return parsedCLIOutput{Text: "finished step a zstd-marker"}, nil
		}
		if prompt == "verify step b" {
			select {
			case taskBDone <- sessionID:
			default:
			}
			return parsedCLIOutput{Text: "finished step b"}, nil
		}
		return parsedCLIOutput{Text: "ok"}, nil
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

	var dispB clefpb.DagDispatchResponse
	callGatewayTestRPC(t, clientPipe, "d-b", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH, &clefpb.DagDispatchRequest{
		ProjectId: proj.GetId(),
		TaskId:    "task-b",
		Title:     "Step B",
		Prompt:    "verify step b",
		ToolId:    "claude",
		DependsOn: []string{"task-a"},
		GateId:    "gate-release",
	}, &dispB)
	if !dispB.GetRefused() || dispB.GetTask().GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_BLOCKED {
		t.Fatalf("expected task-b blocked on task-a, got %+v", &dispB)
	}
	if dispB.GetTask().GetPrompt() != "verify step b" {
		t.Fatalf("expected prompt stored on DagTask, got %q", dispB.GetTask().GetPrompt())
	}

	var dispA clefpb.DagDispatchResponse
	callGatewayTestRPC(t, clientPipe, "d-a", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_DAG_DISPATCH, &clefpb.DagDispatchRequest{
		ProjectId: proj.GetId(),
		TaskId:    "task-a",
		Title:     "Step A",
		Prompt:    "build step a",
		ToolId:    "claude",
	}, &dispA)
	if dispA.GetRefused() || dispA.GetTask().GetSessionId() == "" {
		t.Fatalf("expected task-a dispatched with sessionId, got %+v", &dispA)
	}

	busCh, unsubBus := gw.cfg.Bus.Subscribe()
	defer unsubBus()
	waitForDAGTaskStatus := func(taskID string, want clefpb.DagTaskStatus) {
		t.Helper()
		timeout := time.After(5 * time.Second)
		for {
			snap := gw.Orchestration().GetDAG(proj.GetId())
			for _, task := range snap.GetTasks() {
				if task.GetId() == taskID && task.GetStatus() == want {
					return
				}
			}
			select {
			case <-busCh:
			case <-timeout:
				t.Fatalf("timed out waiting for task %q to reach status %v", taskID, want)
			}
		}
	}

	var taskASessID string
	select {
	case taskASessID = <-taskADone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for task-a execution")
	}

	sessA := gw.sessionSnapshot(taskASessID)
	if sessA == nil || sessA.GetWorktreeMode() != "worktree" || sessA.GetWorktreePath() == "" {
		t.Fatalf("expected task-a to run in isolated git worktree, got %+v", sessA)
	}
	waitForDAGTaskStatus("task-a", clefpb.DagTaskStatus_DAG_TASK_STATUS_COMPLETED)

	select {
	case unexpected := <-taskBDone:
		t.Fatalf("expected task-b to stay blocked behind unresolved gate-release, but ran in %q", unexpected)
	default:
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

	var taskBSessID string
	select {
	case taskBSessID = <-taskBDone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for auto-dispatched task-b after gate resolve")
	}
	sessB := gw.sessionSnapshot(taskBSessID)
	if sessB == nil || sessB.GetWorktreeMode() != "worktree" || sessB.GetWorktreePath() == "" {
		t.Fatalf("expected auto-dispatched task-b to run in isolated git worktree, got %+v", sessB)
	}
	waitForDAGTaskStatus("task-b", clefpb.DagTaskStatus_DAG_TASK_STATUS_COMPLETED)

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

	if _, _, err := gw.Orchestration().DispatchTask(&clefpb.DagDispatchRequest{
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

	restoredDAG := gw2.Orchestration().GetDAG(proj.GetId())
	if len(restoredDAG.GetGates()) != 1 || !restoredDAG.GetGates()[0].GetApproved() {
		t.Fatalf("expected persisted gate across restart, got %+v", restoredDAG.GetGates())
	}
	foundStaleFailed := false
	foundTaskB := false
	for _, task := range restoredDAG.GetTasks() {
		if task.GetId() == "task-stale-running" && task.GetStatus() == clefpb.DagTaskStatus_DAG_TASK_STATUS_FAILED {
			foundStaleFailed = true
		}
		if task.GetId() == "task-b" && task.GetSessionId() == taskBSessID {
			foundTaskB = true
		}
	}
	if !foundStaleFailed {
		t.Fatalf("expected stale RUNNING task downgraded to FAILED after restart, got %+v", restoredDAG.GetTasks())
	}
	if !foundTaskB {
		t.Fatalf("expected task-b with sessionId %q persisted across restart, got %+v", taskBSessID, restoredDAG.GetTasks())
	}

	restoredQueue := gw2.Orchestration().ListQueue(proj.GetMainSessionId())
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
	denied := callTestRPC(t, remoteConn, "rem-gate-create", clefpb.ClefOp_CLEF_OP_ORCHESTRATION_GATE_CREATE, &clefpb.DagGateCreateRequest{
		ProjectId: proj.GetId(),
		GateId:    "gate-remote",
	})
	if denied.GetOk() || denied.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
		t.Fatalf("expected remote mobile denied on ORCHESTRATION_GATE_CREATE, got %+v", denied)
	}
	allowedSearch := callTestRPC(t, remoteConn, "rem-search", clefpb.ClefOp_CLEF_OP_SESSION_SEARCH, &clefpb.SessionSearchRequest{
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
