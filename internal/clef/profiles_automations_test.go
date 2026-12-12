package clef

import (
	"context"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func openGatewayStreamForTest(t *testing.T, gw *Gateway) net.Conn {
	t.Helper()
	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		if err := gw.ServeStream(ctx, serverPipe, PeerContext{Transport: "unix-socket"}); err != nil {
			t.Logf("ServeStream ended: %v", err)
		}
	}()
	t.Cleanup(func() {
		cancel()
		if err := clientPipe.Close(); err != nil {
			t.Logf("close clientPipe: %v", err)
		}
		if err := serverPipe.Close(); err != nil {
			t.Logf("close serverPipe: %v", err)
		}
		<-serveDone
	})
	return clientPipe
}

func callGatewayTestRPCExpectErr(
	t *testing.T,
	clientPipe net.Conn,
	reqID string,
	op clefpb.ClefOp,
	reqMsg proto.Message,
) *clefpb.RpcError {
	t.Helper()
	payload, err := proto.Marshal(reqMsg)
	if err != nil {
		t.Fatal(err)
	}
	reqBytes, err := proto.Marshal(&clefpb.RpcRequest{
		ReqId:   reqID,
		Op:      op,
		Payload: payload,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(clientPipe, bus.FrameKindRPCReq, reqBytes); err != nil {
		t.Fatalf("EncodeFrame %s: %v", reqID, err)
	}
	for {
		kind, body, err := bus.DecodeFrame(clientPipe)
		if err != nil {
			t.Fatalf("DecodeFrame %s: %v", reqID, err)
		}
		if kind != bus.FrameKindRPCRes {
			continue
		}
		var rpcRes clefpb.RpcResponse
		if err := proto.Unmarshal(body, &rpcRes); err != nil {
			t.Fatal(err)
		}
		if rpcRes.GetOk() {
			t.Fatalf("expected RPC %s to fail, but succeeded", reqID)
		}
		return rpcRes.GetError()
	}
}

func TestProfilesAndAutomationsCRUDAndPersistence(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	clientPipe := openGatewayStreamForTest(t, gw)

	busCh, unsub := gw.cfg.Bus.Subscribe()
	defer unsub()

	var createdProf clefpb.AgentProfile
	callGatewayTestRPC(t, clientPipe, "prof-create", clefpb.ClefOp_CLEF_OP_PROFILES_UPSERT, &clefpb.AgentProfile{
		Name:          "Release Guardian",
		Role:          "QA & Verification",
		Description:   "Verifies releases",
		DefaultToolId: "codex",
		SystemPrompt:  "Always run make check-gate",
	}, &createdProf)
	if !strings.HasPrefix(createdProf.GetId(), "profile-") || createdProf.GetDefaultToolId() != "codex" {
		t.Fatalf("unexpected created profile: %+v", &createdProf)
	}

	gw.stateMu.Lock()
	gw.profiles[createdProf.GetId()].CompletedCount = 3
	gw.stateMu.Unlock()

	var updatedProf clefpb.AgentProfile
	callGatewayTestRPC(t, clientPipe, "prof-update", clefpb.ClefOp_CLEF_OP_PROFILES_UPSERT, &clefpb.AgentProfile{
		Id:            createdProf.GetId(),
		Name:          "Release Guardian v2",
		Role:          "Release QA",
		DefaultToolId: "claude",
	}, &updatedProf)
	if updatedProf.GetCompletedCount() != 3 || updatedProf.GetName() != "Release Guardian v2" {
		t.Fatalf("expected completed count preserved on update, got %+v", &updatedProf)
	}

	sawProfileDelta := false
	sawAutoDelta := false
	drainSync := func() {
		for {
			select {
			case ev := <-busCh:
				if ev.DeltaOp == int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_PROFILES_UPDATED) {
					sawProfileDelta = true
				}
				if ev.DeltaOp == int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_AUTOMATIONS_UPDATED) {
					sawAutoDelta = true
				}
			default:
				return
			}
		}
	}
	drainSync()
	if !sawProfileDelta {
		t.Fatal("expected SYNC_DELTA_OP_PROFILES_UPDATED on bus")
	}

	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "proj-create", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "AutoProj", Dir: repoDir, CoordinatorTool: "claude",
	}, &proj)

	callGatewayTestRPCExpectErr(t, clientPipe, "auto-empty-prompt", clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT, &clefpb.Automation{
		Name: "Missing Prompt",
	})
	callGatewayTestRPCExpectErr(t, clientPipe, "auto-bad-proj", clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT, &clefpb.Automation{
		Name:      "Bad Proj",
		ProjectId: "proj-missing",
		Prompt:    "check tests",
	})

	var createdAuto clefpb.Automation
	callGatewayTestRPC(t, clientPipe, "auto-create", clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT, &clefpb.Automation{
		Name:      "Nightly Audit",
		ProjectId: proj.GetId(),
		ToolId:    "claude",
		Prompt:    "Run security audit",
		Schedule:  "@daily",
		Enabled:   true,
	}, &createdAuto)
	if !strings.HasPrefix(createdAuto.GetId(), "auto-") || !createdAuto.GetEnabled() {
		t.Fatalf("unexpected created automation: %+v", &createdAuto)
	}
	drainSync()
	if !sawAutoDelta {
		t.Fatal("expected SYNC_DELTA_OP_AUTOMATIONS_UPDATED on bus")
	}

	var boot clefpb.BootstrapResponse
	callGatewayTestRPC(t, clientPipe, "boot-1", clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{}, &boot)
	if len(boot.GetAutomations()) != 1 || boot.GetAutomations()[0].GetId() != createdAuto.GetId() {
		t.Fatalf("expected BootstrapResponse.Automations to include %q, got %+v", createdAuto.GetId(), boot.GetAutomations())
	}

	var profList clefpb.ListProfilesResponse
	callGatewayTestRPC(t, clientPipe, "prof-list", clefpb.ClefOp_CLEF_OP_PROFILES_LIST, &clefpb.ListProfilesRequest{}, &profList)
	for _, p := range profList.GetProfiles() {
		var delRes clefpb.DeleteProfileResponse
		callGatewayTestRPC(t, clientPipe, "prof-del-"+p.GetId(), clefpb.ClefOp_CLEF_OP_PROFILES_DELETE, &clefpb.DeleteProfileRequest{
			ProfileId: p.GetId(),
		}, &delRes)
		if !delRes.GetDeleted() {
			t.Fatalf("expected delete true for %q", p.GetId())
		}
	}

	if closeErr := gw.Close(); closeErr != nil {
		t.Fatalf("close gw1: %v", closeErr)
	}

	gw2 := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if err := gw2.Close(); err != nil {
			t.Logf("close gw2: %v", err)
		}
	})
	clientPipe2 := openGatewayStreamForTest(t, gw2)

	var profList2 clefpb.ListProfilesResponse
	callGatewayTestRPC(t, clientPipe2, "prof-list-2", clefpb.ClefOp_CLEF_OP_PROFILES_LIST, &clefpb.ListProfilesRequest{}, &profList2)
	if len(profList2.GetProfiles()) != 0 {
		t.Fatalf("expected deleted default profiles not to resurrect across restart, got %+v", profList2.GetProfiles())
	}

	var autoList2 clefpb.ListAutomationsResponse
	callGatewayTestRPC(t, clientPipe2, "auto-list-2", clefpb.ClefOp_CLEF_OP_AUTOMATIONS_LIST, &clefpb.ListAutomationsRequest{}, &autoList2)
	if len(autoList2.GetAutomations()) != 1 || autoList2.GetAutomations()[0].GetName() != "Nightly Audit" {
		t.Fatalf("expected persisted automation after restart, got %+v", autoList2.GetAutomations())
	}

	var delAutoRes clefpb.DeleteAutomationResponse
	callGatewayTestRPC(t, clientPipe2, "auto-del", clefpb.ClefOp_CLEF_OP_AUTOMATIONS_DELETE, &clefpb.DeleteAutomationRequest{
		AutomationId: createdAuto.GetId(),
	}, &delAutoRes)
	if !delAutoRes.GetDeleted() {
		t.Fatalf("expected automation delete=true")
	}
}

func TestAutomationRunAndEmployeeProfileExecution(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	gw := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Logf("close gw: %v", err)
		}
	})
	clientPipe := openGatewayStreamForTest(t, gw)

	var mu sync.Mutex
	var capturedPrompts []string
	autoDone := make(chan struct{}, 1)
	gw.toolExecHook = func(_ context.Context, sessionID, _ string, _ string, prompt string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		mu.Lock()
		capturedPrompts = append(capturedPrompts, prompt)
		mu.Unlock()
		if strings.Contains(prompt, "Run weekly checks") {
			select {
			case autoDone <- struct{}{}:
			default:
			}
		}
		return parsedCLIOutput{Text: "ok " + sessionID}, nil
	}

	var auto clefpb.Automation
	callGatewayTestRPC(t, clientPipe, "auto-upsert", clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT, &clefpb.Automation{
		Name:     "Weekly Check",
		ToolId:   "claude",
		Prompt:   "Run weekly checks",
		Schedule: "@weekly",
		Enabled:  true,
	}, &auto)

	var runEv clefpb.TurnEvent
	callGatewayTestRPC(t, clientPipe, "auto-run", clefpb.ClefOp_CLEF_OP_AUTOMATIONS_RUN, &clefpb.RunAutomationRequest{
		AutomationId: auto.GetId(),
	}, &runEv)
	if runEv.GetSessionId() == "" || runEv.GetRunId() == "" {
		t.Fatalf("expected non-empty session_id and run_id from AUTOMATIONS_RUN, got %+v", &runEv)
	}

	select {
	case <-autoDone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for automation toolExecHook")
	}

	var autosAfter clefpb.ListAutomationsResponse
	callGatewayTestRPC(t, clientPipe, "auto-list-after", clefpb.ClefOp_CLEF_OP_AUTOMATIONS_LIST, &clefpb.ListAutomationsRequest{}, &autosAfter)
	if len(autosAfter.GetAutomations()) != 1 || autosAfter.GetAutomations()[0].GetLastRunAt() == "" {
		t.Fatalf("expected LastRunAt updated after run, got %+v", autosAfter.GetAutomations())
	}

	var emp clefpb.AgentProfile
	callGatewayTestRPC(t, clientPipe, "emp-upsert", clefpb.ClefOp_CLEF_OP_PROFILES_UPSERT, &clefpb.AgentProfile{
		Name:          "Security Auditor",
		Role:          "AppSec",
		Description:   "Finds security vulnerabilities",
		DefaultToolId: "codex",
		SystemPrompt:  "Verify every trust boundary",
	}, &emp)

	var empSess clefpb.Session
	callGatewayTestRPC(t, clientPipe, "emp-sess", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:          "Audit Session",
		AgentProfileId: emp.GetId(),
	}, &empSess)
	if empSess.GetToolId() != "codex" {
		t.Fatalf("expected employee session to inherit DefaultToolId codex, got %q", empSess.GetToolId())
	}

	promptBlock := gw.resolveSessionAgentProfilePrompt(empSess.GetId())
	if !strings.Contains(promptBlock, "Security Auditor") || !strings.Contains(promptBlock, "Verify every trust boundary") {
		t.Fatalf("unexpected employee prompt block: %q", promptBlock)
	}

	if err := gw.executeAgentTurn(context.Background(), nil, empSess.GetId(), "run-emp-1", "codex", "Audit auth", &clefpb.SendPromptRequest{
		SessionId: empSess.GetId(),
		ToolId:    "codex",
		Prompt:    "Audit auth",
	}); err != nil {
		t.Fatalf("executeAgentTurn failed: %v", err)
	}

	gw.stateMu.RLock()
	gotCount := gw.profiles[emp.GetId()].GetCompletedCount()
	gw.stateMu.RUnlock()
	if gotCount != 1 {
		t.Fatalf("expected employee CompletedCount=1 after turn, got %d", gotCount)
	}
}

func TestChatToolsCreateEmployeesAndAutomations(t *testing.T) {
	tmp := t.TempDir()
	solirHome := filepath.Join(tmp, "solir")
	userHome := filepath.Join(tmp, "user")
	repoDir := filepath.Join(userHome, "repo")
	initGatewayGitRepo(t, repoDir)

	gw := openTestProjectGateway(t, solirHome, userHome)
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Logf("close gw: %v", err)
		}
	})
	clientPipe := openGatewayStreamForTest(t, gw)

	welcomeDone := make(chan struct{}, 1)
	gw.toolExecHook = func(_ context.Context, _ string, _ string, _ string, _ string, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		select {
		case welcomeDone <- struct{}{}:
		default:
		}
		return parsedCLIOutput{Text: "done"}, nil
	}

	var welcomeSend clefpb.SendPromptResponse
	callGatewayTestRPC(t, clientPipe, "send-welcome", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId:      "sess-solir-welcome",
		Prompt:         "Create a QA employee",
		ToolId:         "claude",
		IdempotencyKey: "idem-welcome-1",
	}, &welcomeSend)
	select {
	case <-welcomeDone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for welcome session turn")
	}

	genCfg, _, err := gw.prepareCoordinatorForRun("sess-solir-welcome")
	if err != nil || !genCfg.IsGeneralChat || genCfg.SocketPath == "" {
		t.Fatalf("expected general chat coordinator bridge for sess-solir-welcome, got cfg=%+v err=%v", genCfg, err)
	}
	client := newUnixCoordClient(genCfg.SocketPath)
	t.Cleanup(client.CloseIdleConnections)

	empRes := postCoordinatorTool(t, client, genCfg.SocketPath, genCfg.Token, workspaceScopeProjectID, "sess-solir-welcome", "solir_create_employee", map[string]any{
		"name":            "Chat Created QA",
		"role":            "Test Engineer",
		"description":     "Created through chat",
		"default_tool_id": "claude",
		"system_prompt":   "Always verify edge cases",
	})
	empMap, _ := empRes["employee"].(map[string]any)
	empID, _ := empMap["id"].(string)
	if empID == "" || empMap["name"] != "Chat Created QA" {
		t.Fatalf("unexpected solir_create_employee output: %+v", empRes)
	}

	empList := postCoordinatorTool(t, client, genCfg.SocketPath, genCfg.Token, workspaceScopeProjectID, "sess-solir-welcome", "solir_list_employees", map[string]any{})
	if emps, ok := empList["employees"].([]any); !ok || len(emps) == 0 {
		t.Fatalf("expected non-empty employees from solir_list_employees, got %+v", empList)
	}

	var proj clefpb.Project
	callGatewayTestRPC(t, clientPipe, "proj-create", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "ChatAutoProj", Dir: repoDir, CoordinatorTool: "claude",
	}, &proj)
	mainCfg, _, err := gw.prepareCoordinatorForRun(proj.GetMainSessionId())
	if err != nil || !mainCfg.IsMainChat || mainCfg.SocketPath == "" {
		t.Fatalf("expected project main chat bridge, got cfg=%+v err=%v", mainCfg, err)
	}

	autoRes := postCoordinatorTool(t, client, mainCfg.SocketPath, mainCfg.Token, proj.GetId(), proj.GetMainSessionId(), "solir_create_automation", map[string]any{
		"name":     "Chat Sync Check",
		"prompt":   "Check git status",
		"schedule": "@hourly",
	})
	autoMap, _ := autoRes["automation"].(map[string]any)
	autoID, _ := autoMap["id"].(string)
	if autoID == "" || autoMap["project_id"] != proj.GetId() {
		t.Fatalf("expected project-scoped automation from main chat, got %+v", autoRes)
	}

	autoList := postCoordinatorTool(t, client, mainCfg.SocketPath, mainCfg.Token, proj.GetId(), proj.GetMainSessionId(), "solir_list_automations", map[string]any{})
	if autos, ok := autoList["automations"].([]any); !ok || len(autos) != 1 {
		t.Fatalf("expected 1 automation in solir_list_automations, got %+v", autoList)
	}

	runRes := postCoordinatorTool(t, client, genCfg.SocketPath, genCfg.Token, workspaceScopeProjectID, "sess-solir-welcome", "solir_run_automation", map[string]any{
		"automation_id": autoID,
	})
	if runRes["ok"] != true || runRes["session_id"] == "" {
		t.Fatalf("unexpected solir_run_automation result: %+v", runRes)
	}

	delRes := postCoordinatorTool(t, client, genCfg.SocketPath, genCfg.Token, workspaceScopeProjectID, "sess-solir-welcome", "solir_delete_employee", map[string]any{
		"profile_id": empID,
	})
	if delRes["deleted"] != true {
		t.Fatalf("expected solir_delete_employee deleted=true, got %+v", delRes)
	}

	agyPrompt := buildCoordinatorPromptForCLI("agy", genCfg)
	if !strings.Contains(agyPrompt, "solir_create_employee") || !strings.Contains(agyPrompt, "solir_create_automation") {
		t.Fatalf("expected agy general-chat prompt to document solir_create_employee and solir_create_automation, got %q", agyPrompt)
	}
}
