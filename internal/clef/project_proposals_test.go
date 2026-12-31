package clef

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func submitProjectRequest(t *testing.T, env *waveTestEnv, in *clefpb.SendPromptRequest, key string) (*clefpb.SendPromptResponse, error) {
	t.Helper()
	payload, err := proto.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	local := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	result, err := env.gw.opSessionSend(t.Context(), local, &clefpb.RpcRequest{Payload: payload, IdempotencyKey: key})
	if err != nil {
		return nil, err
	}
	return result.(*clefpb.SendPromptResponse), nil
}

func TestProjectProposalToolsScopedToLiveTurn(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.turnModes.Store(env.mainID, proposeMode)
	end := g.beginSessionRun(env.mainID, "run-suggest")
	cfg, _, err := g.prepareCoordinatorForRun(env.mainID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(cfg.SystemPrompt, proposalTool) || strings.Contains(cfg.SystemPrompt, "project_dispatch_thread") {
		t.Fatal("proposal prompt advertises immediate dispatch")
	}
	for _, name := range []string{"project_dispatch_thread", "project_stop_thread", "project_memory_write", "project_pty_write_stdin", "ui_render_surface", "solir_run_automation"} {
		if err := g.authorizeCoordinatorSessionScope(env.project.Id, env.mainID, name); err == nil {
			t.Fatalf("unexpected proposal tool %s", name)
		}
	}
	input := map[string]any{"title": "Edit the form", "prompt": "Adjust form spacing", "use_worktree": true}
	if _, err := callCoordToolDirect(env.client, cfg.SocketPath, cfg.Token, env.project.Id, env.mainID, dispatchThreadTool, input); err == nil {
		t.Fatal("suggestion credentials dispatched a thread")
	}
	for range orchestration.DefaultSuggestions {
		out := postCoordinatorTool(t, env.client, cfg.SocketPath, cfg.Token, env.project.Id, env.mainID, proposalTool, input)
		if out["status"] != "proposed" || out["proposal_id"] == "" || out["thread_id"] != nil {
			t.Fatalf("unexpected receipt %v", out)
		}
	}
	if _, err := callCoordToolDirect(env.client, cfg.SocketPath, cfg.Token, env.project.Id, env.mainID, proposalTool, input); err == nil {
		t.Fatal("suggestion limit bypassed")
	}
	restored := orchestration.New()
	restored.ImportSubagents(g.orch.ExportSubagents())
	for _, item := range restored.ListAllSubagents() {
		if item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED || item.RunId != "" || item.Proposal.RequestRunId != "run-suggest" {
			t.Fatalf("unfinished proposal became actionable on restart: %v", item)
		}
	}
	end()
	g.turnModes.Store(env.mainID, "coordinate")
	defer g.beginSessionRun(env.mainID, "run-coordinate")()
	if _, err := callCoordToolDirect(env.client, cfg.SocketPath, cfg.Token, env.project.Id, env.mainID, dispatchThreadTool, input); err == nil {
		t.Fatal("old proposal token dispatched on a newer turn")
	}
	if _, err := callCoordToolDirect(env.client, cfg.SocketPath, cfg.Token, env.project.Id, env.mainID, proposalTool, input); err == nil {
		t.Fatal("late proposal accepted")
	}
	if len(g.sessionsMeta) != 1 || len(g.orch.ListAllSubagents()) != orchestration.DefaultSuggestions || len(g.ledger.ActiveWaves) != 0 {
		t.Fatal("suggestion started a worker or a wave")
	}
}

func TestProjectProposalReadOnlyContext(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	if _, err := g.projects.WriteProjectMemory(env.project.Id, "Keep the desktop prototype", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := g.projects.WriteProjectArtifact(env.project.Id, "review.md", "Project Review", env.mainID, "Coordinator", []byte("Report complete")); err != nil {
		t.Fatal(err)
	}
	g.turnModes.Store(env.mainID, proposeMode)
	defer g.beginSessionRun(env.mainID, "run-context")()
	in := &clefpb.SendPromptRequest{SessionId: env.mainID, WorkspaceMode: proposeMode, ToolId: "claude", MountedMcps: []string{"other"}}
	ep, prompt, tools, extra, cfg, grants, err := g.turnContext(in)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, "Keep the desktop prototype") || !strings.Contains(prompt, "review.md") || strings.Contains(prompt, dispatchThreadTool) {
		t.Fatalf("lost project context: %s", prompt)
	}
	if ep.SocketPath != "" || len(grants)+len(extra) != 0 || len(tools) != 1 || tools["solir-coordinator"] == nil {
		t.Fatal("unexpected integration enabled")
	}
	turn := adapters.TurnRequest{ToolID: in.ToolId}
	g.configureAgentTurn(t.Context(), in, &turn)
	if !slices.Equal(turn.ExtraArgs, []string{"--tools", "Read,Glob,Grep"}) {
		t.Fatal("unexpected built-in tools enabled")
	}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://unix/tools", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	req.Header.Set("X-Solir-Session-Id", env.mainID)
	list := readCoordinatorTools(t, env.client, req)
	allowed := []string{proposalTool, "project_list_threads", "project_inspect_thread", "project_memory_read", "project_artifact_list", "project_artifact_read"}
	if len(list) != len(allowed) {
		t.Fatalf("unexpected proposal tools: %v", list)
	}
	for _, tool := range list {
		name, _ := tool["name"].(string)
		if !slices.Contains(allowed, name) {
			t.Fatalf("unexpected advertised tool %v", tool)
		}
	}
	report := postCoordinatorTool(t, env.client, cfg.SocketPath, cfg.Token, env.project.Id, env.mainID, "project_artifact_read", map[string]any{"path": "review.md"})
	if report["content"] != "Report complete" {
		t.Fatalf("missing artifact: %v", report)
	}
}

func TestProjectProposalLocalSubmission(t *testing.T) {
	env := newWaveTestEnv(t)
	in := &clefpb.SendPromptRequest{SessionId: env.mainID, Prompt: "check the files", WorkspaceMode: proposeMode}
	if err := env.gw.validateProjectAction(nil, in, "key"); err == nil {
		t.Fatal("remote suggestion accepted")
	}
	if _, err := env.gw.sendSessionPrompt(t.Context(), nil, in, "key"); err == nil {
		t.Fatal("indirect send accepted")
	}
	in.ThreadStarts = []*clefpb.ThreadStart{{ProposalId: "task"}}
	for _, mode := range []string{"coordinate", "read", proposeMode} {
		in.WorkspaceMode = mode
		if _, err := submitProjectRequest(t, env, in, "key"); err == nil {
			t.Fatalf("thread start accepted in %s mode", mode)
		}
	}
	in.WorkspaceMode = startThreadsMode
	if err := env.gw.validateProjectAction(nil, in, "key"); err == nil {
		t.Fatal("remote start accepted")
	}
	if _, err := submitProjectRequest(t, env, in, ""); err == nil {
		t.Fatal("start without idempotency key accepted")
	}
	if _, err := submitProjectRequest(t, env, in, "key"); err == nil {
		t.Fatal("unknown proposal accepted")
	}
	in.ThreadStarts = append(in.ThreadStarts, in.ThreadStarts[0])
	if _, err := submitProjectRequest(t, env, in, "key"); err == nil {
		t.Fatal("duplicate selection accepted")
	}
}

func TestProjectProposalReviewedHandoff(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	if _, err := g.projects.WriteProjectMemory(env.project.Id, "Private previous decision", ""); err != nil {
		t.Fatal(err)
	}
	ids := suggestTestThreads(t, env, "older", map[string]any{"prompt": "Inspect the older source"})
	_, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: env.mainID, ProjectID: env.project.Id, CLI: "codex", Type: sessionlog.EventChatPrompt,
		BlockID: "blk-u-reviewed", BlockKind: sessionlog.BlockText, Payload: map[string]any{"role": "user", "content": "New discussion"},
		Run: &sessionlog.RunFact{ID: "reviewed", Status: sessionlog.RunAccepted, Mode: proposeMode, Reviewed: "Reviewed handoff"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.batchReviewRequest(startTestThreads(env, ids[0]), []*clefpb.SubagentActivity{g.orch.Proposal(ids[0])}); err == nil {
		t.Fatal("old request crossed a reviewed handoff")
	}
	defer g.beginSessionRun(env.mainID, "reviewed")()
	cfg, _, err := g.prepareCoordinatorForRun(env.mainID)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(cfg.SystemPrompt, "Private previous decision") {
		t.Fatal("reviewed handoff included earlier project knowledge")
	}
	for _, name := range []string{"project_memory_read", "project_artifact_list", "project_artifact_read", "project_list_threads", "project_inspect_thread"} {
		if err := g.authorizeCoordinatorSessionScope(env.project.Id, env.mainID, name); err == nil {
			t.Fatalf("handoff exposed tool %q", name)
		}
	}
}

func TestProjectNativeCodexScope(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	req := &clefpb.SendPromptRequest{WorkspaceMode: "read"}
	turn := adapters.TurnRequest{SessionID: env.mainID, ToolID: "codex", Model: "first", WorkDir: "workspace"}
	scope := func() [32]byte {
		g.ensureNativeScope(req, &turn)
		g.runStateMu.RLock()
		defer g.runStateMu.RUnlock()
		return g.sessionActivity[env.mainID].nativeScope
	}
	first := scope()
	turn.Model = "second"
	if scope() != first {
		t.Fatal("native Codex model switch discarded the thread")
	}
	turn.WorkDir = "another"
	if scope() == first {
		t.Fatal("workspace change reused a native thread")
	}
	turn.Model = ""
	auto := scope()
	turn.Env = map[string]string{"SOLIR_MAAS_API_KEY": ""}
	routed := scope()
	if auto == routed {
		t.Fatal("native auto reused a routed model scope")
	}
	turn.Model = "first"
	if scope() == routed {
		t.Fatal("routed Codex model switch reused a provider scope")
	}
	turn.ToolID, turn.Env = "claude", nil
	other := scope()
	turn.Model = "second"
	if scope() == other {
		t.Fatal("unrelated adapter scope changed")
	}
}

func proposalTestHook(_ context.Context, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
	return parsedCLIOutput{Text: "Done"}, nil
}

func TestProjectProposalInterruptedRequest(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.toolExecHook = func(_ context.Context, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		cfg, _, err := g.prepareCoordinatorForRun(env.mainID)
		if err != nil {
			return parsedCLIOutput{}, err
		}
		input := map[string]any{"title": "Review", "prompt": "Read the report"}
		if _, err := callCoordToolDirect(env.client, cfg.SocketPath, cfg.Token, env.project.Id, env.mainID, proposalTool, input); err != nil {
			return parsedCLIOutput{}, err
		}
		return parsedCLIOutput{}, context.Canceled
	}
	in := &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "claude", WorkspaceMode: proposeMode, Prompt: "/verify"}
	if _, err := submitProjectRequest(t, env, in, "interrupted"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	items := g.orch.ListAllSubagents()
	if len(items) != 1 || items[0].Status != clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED {
		t.Fatalf("lost interruption: %v", items)
	}
	g.toolExecHook = proposalTestHook
	in.Prompt = "What does this setting mean?"
	if _, err := submitProjectRequest(t, env, in, "question"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if _, err := submitProjectRequest(t, env, startTestThreads(env, items[0].Id), "invalid"); err == nil {
		t.Fatal("a newer question revived the interrupted request")
	}
	editFixtureProposal(t, g.orch, items[0].Id, func(item *clefpb.SubagentActivity) {
		item.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING
	})
	if _, err := submitProjectRequest(t, env, startTestThreads(env, items[0].Id), "stale-snapshot"); err == nil {
		t.Fatal("a stale snapshot revived the interrupted request")
	}
}

func TestProjectProposalClaimCompetition(t *testing.T) {
	store := orchestration.New()
	first, err := store.AddProposal(&clefpb.SubagentActivity{
		Id: "suggestion", ParentSessionId: "parent", RunId: "original", Role: "Title", Prompt: "Assignment",
		Status: clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING, Proposal: &clefpb.ThreadProposal{RequestRunId: "original"},
	}, orchestration.DefaultSuggestions)
	if err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	ready := make(chan struct{})
	for _, run := range []string{"run-one", "run-two"} {
		item := proto.CloneOf(first)
		go func() {
			<-ready
			results <- store.CommitActivities(orchestration.StartProposals(run, []*clefpb.SubagentActivity{item}), store.ExportSubagents(), func() error { return nil })
		}()
	}
	close(ready)
	claimedA, claimedB := <-results, <-results
	if (claimedA == nil) == (claimedB == nil) {
		t.Fatalf("expected a single claim, got %v and %v", claimedA, claimedB)
	}
}
