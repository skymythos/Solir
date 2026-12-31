package clef

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

func suggestTestThreads(t *testing.T, env *waveTestEnv, key string, inputs ...map[string]any) []string {
	t.Helper()
	g := env.gw
	var ids []string
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId != env.mainID || req.WorkspaceMode != proposeMode {
			return parsedCLIOutput{}, fmt.Errorf("unexpected dispatch %s", req.WorkspaceMode)
		}
		cfg, _, err := g.prepareCoordinatorForRun(env.mainID)
		if err != nil {
			return parsedCLIOutput{}, err
		}
		for _, input := range inputs {
			result, err := callCoordToolDirect(env.client, cfg.SocketPath, cfg.Token, env.project.Id, env.mainID, proposalTool, input)
			if err != nil {
				return parsedCLIOutput{}, err
			}
			id, _ := result["proposal_id"].(string)
			ids = append(ids, id)
		}
		return proposalTestHook(ctx, req)
	}
	in := &clefpb.SendPromptRequest{SessionId: env.mainID, WorkspaceMode: proposeMode, Prompt: "Inspect the existing project"}
	if _, err := submitProjectRequest(t, env, in, key); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if len(ids) != len(inputs) || g.runSnapshot(env.mainID).GetStatus() != "done" {
		t.Fatalf("incomplete proposals: %v, %v", ids, g.runSnapshot(env.mainID))
	}
	return ids
}

func startTestThreads(env *waveTestEnv, ids ...string) *clefpb.SendPromptRequest {
	req := &clefpb.SendPromptRequest{SessionId: env.mainID, WorkspaceMode: startThreadsMode, ToolId: "claude", Prompt: "Start reviewed threads"}
	for _, id := range ids {
		req.ThreadStarts = append(req.ThreadStarts, &clefpb.ThreadStart{ProposalId: id})
	}
	return req
}

func TestProjectProposalStartOnce(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"title": "Inspect", "prompt": "Read checkout details", "cli": "codex", "model": "first"}, map[string]any{"title": "Other", "prompt": "Inspect tags"})
	if len(g.sessionsMeta) != 1 {
		t.Fatal("child created before acceptance")
	}
	g.orch.ImportSubagents(g.orch.ExportSubagents())
	pending := g.orch.Proposal(ids[0])
	if pending.RunId == "" || pending.RunId != pending.Proposal.RequestRunId || pending.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING {
		t.Fatalf("lost completed suggestion on restart: %v", pending)
	}
	var children []*clefpb.SendPromptRequest
	var parents int
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId == env.mainID {
			parents++
			return proposalTestHook(ctx, req)
		}
		children = append(children, proto.CloneOf(req))
		return proposalTestHook(ctx, req)
	}
	approved := startTestThreads(env, ids[0])
	approved.ThreadStarts[0].Model = "future-model"
	approved.ThreadStarts[0].Effort = "high"
	approved.ThreadStarts[0].Note = "Include untracked files"
	withConsent := proto.CloneOf(approved)
	withConsent.VerifyScriptSha256 = "verification"
	if _, err := submitProjectRequest(t, env, withConsent, "consent"); err == nil {
		t.Fatal("thread approval granted script consent")
	}
	receipt, err := submitProjectRequest(t, env, approved, "start-once")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if len(children) != 1 || parents != 1 {
		t.Fatalf("expected one child and one review only, got %d children and %d parent turns, %v", len(children), parents, g.runSnapshot(env.mainID))
	}
	child := children[0]
	if child.WorkspaceMode != "read" || child.Model != "future-model" || child.Effort != "high" || child.ToolId != "codex" || !strings.Contains(child.Prompt, "Read checkout details") || !strings.Contains(child.Prompt, "Include untracked files") {
		t.Fatalf("wrong assignment: %v", child)
	}
	act := g.orch.Proposal(ids[0])
	if act.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED || act.ChildSessionId != child.SessionId || act.RunId != receipt.RunId {
		t.Fatalf("unlinked start: %v", act)
	}
	if g.orch.Proposal(ids[1]).Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING {
		t.Fatal("unselected task changed")
	}
	second, err := submitProjectRequest(t, env, approved, "start-once")
	if err != nil || second.RunId != receipt.RunId {
		t.Fatalf("receipt replay failed: %v, %v", second, err)
	}
	if _, err = submitProjectRequest(t, env, approved, "start-again"); err == nil {
		t.Fatal("consumed suggestion accepted twice")
	}
	if _, err = submitProjectRequest(t, env, startTestThreads(env, ids...), "both"); err == nil {
		t.Fatal("partially consumed selection accepted")
	}
	event, ok := g.cfg.Sessions.RecordedEvent(env.mainID, "start-once")
	if !ok || !strings.Contains(string(event.Payload), "Inspect the existing project") || !strings.Contains(string(event.Payload), "Include untracked files") || strings.Contains(string(event.Payload), "Inspect tags") {
		t.Fatal("missing original verification request")
	}
}

func TestProjectProposalStaleBatch(t *testing.T) {
	env := newWaveTestEnv(t)
	input := map[string]any{"title": "Check", "prompt": "Inspect the repository"}
	a := suggestTestThreads(t, env, "first", input)[0]
	b := suggestTestThreads(t, env, "second", input)[0]
	in := startTestThreads(env, a, b)
	if _, err := submitProjectRequest(t, env, in, "mismatched"); err == nil {
		t.Fatal("accepted a batch from two requests")
	}
	store := env.gw.orch
	if store.Proposal(a).Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING {
		t.Fatal("invalid batch consumed the first suggestion")
	}
	editFixtureProposal(t, store, a, func(item *clefpb.SubagentActivity) {
		item.Proposal.Epoch++
	})
	if _, err := submitProjectRequest(t, env, startTestThreads(env, a), "stale"); err == nil {
		t.Fatal("accepted a stale suggestion")
	}
	if err := store.CommitActivities(orchestration.StartProposals("run-aborted", []*clefpb.SubagentActivity{store.Proposal(b)}), store.ExportSubagents(), func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	store.ImportSubagents(store.ExportSubagents())
	if store.Proposal(b).Status != clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED {
		t.Fatal("interrupted proposal remained active after restart")
	}
	if _, err := submitProjectRequest(t, env, startTestThreads(env, b), "interrupted"); err == nil {
		t.Fatal("restarted an uncertain dispatch")
	}
}

func TestProjectProposalReuseAndAutoModel(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		ProjectId: env.project.Id, ParentSessionId: env.mainID, ToolId: "codex", Model: "previous", Effort: "high", Title: "Existing",
	})
	if err != nil {
		t.Fatal(err)
	}
	g.orch.UpsertSubagent(&clefpb.SubagentActivity{
		Id: child.Id, ParentSessionId: env.mainID, ChildSessionId: child.Id, ToolId: child.ToolId,
		Model: child.Model, RunId: "previous-run", Output: "Previous report", InputTokens: 47,
		Status: clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED,
	})
	input := map[string]any{"thread_id": child.Id, "prompt": "Inspect current state", "model": "previous", "effort": "high"}
	ids := suggestTestThreads(t, env, "suggest", input, input)
	if _, err = submitProjectRequest(t, env, startTestThreads(env, ids...), "same-target"); err == nil {
		t.Fatal("two assignments to the same thread accepted")
	}
	var started []*clefpb.SendPromptRequest
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId != env.mainID {
			started = append(started, proto.CloneOf(req))
		}
		return proposalTestHook(ctx, req)
	}
	req := startTestThreads(env, ids[1])
	req.Prompt = "/verify"
	req.ThreadStarts[0].Model = "auto"
	stop := g.beginSessionRun(child.Id, "busy")
	if _, err = submitProjectRequest(t, env, req, "wrong-time"); err == nil {
		t.Fatal("reassigned an active child")
	}
	stop()
	g.setSessionRunStatus(child.Id, "done")
	if _, err = submitProjectRequest(t, env, req, "continue"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if len(started) != 1 || started[0].SessionId != child.Id || started[0].Model != "" || started[0].Effort != "" || len(g.sessionsMeta) != 2 {
		t.Fatalf("unexpected auto continuation %v", started)
	}
	assertAutoChild(t, g, child.Id)
	next := startTestThreads(env, ids[0])
	suggestion := g.orch.Proposal(ids[0])
	if suggestion.Model != "previous" || suggestion.Proposal.Effort != "high" {
		t.Fatalf("missing original recommendation %v", suggestion)
	}
	next.ThreadStarts[0].Model = suggestion.Model
	if _, err := submitProjectRequest(t, env, next, "stale-selection"); err == nil || len(started) != 1 {
		t.Fatal("a different suggestion continued a thread changed since review")
	}
	execute := g.toolExecHook
	fresh := suggestTestThreads(t, env, "refreshed", input)
	g.toolExecHook = execute
	next = startTestThreads(env, fresh[0])
	next.ThreadStarts[0].Model = suggestion.Model
	if _, err := submitProjectRequest(t, env, next, "clear-effort"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if len(started) != 2 || started[1].SessionId != child.Id || started[1].Model != "previous" || started[1].Effort != "" {
		t.Fatalf("explicit model selection restored a previous effort: %v", started)
	}
}

func assertAutoChild(t *testing.T, g *Gateway, id string) {
	t.Helper()
	sess := g.sessionSnapshot(id)
	if sess == nil || sess.ToolId != "codex" || sess.Model != "" || sess.Effort != "" {
		t.Fatalf("auto selection was not saved on the child %v", sess)
	}
	for _, act := range g.orch.ListAllSubagents() {
		if act.Id != id {
			continue
		}
		if act.Model != "" || act.InputTokens != 0 || act.Output == "Previous report" {
			t.Fatalf("new activity inherited an earlier selection or result: %v", act)
		}
		return
	}
	t.Fatal("missing activity for auto selection")
}

func TestProjectProposalAutoNewCodexThread(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.syncSessionRuntimeSelection(env.mainID, "codex", "parent-selection", "high")
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"prompt": "Inspect checkout"})
	suggested := g.orch.Proposal(ids[0])
	if suggested.ToolId != "codex" || suggested.Model != "parent-selection" || suggested.Proposal.Effort != "high" {
		t.Fatalf("suggestion did not inherit parent runtime: %v", suggested)
	}
	var children []*clefpb.SendPromptRequest
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId != env.mainID {
			children = append(children, proto.CloneOf(req))
		}
		return proposalTestHook(ctx, req)
	}
	in := startTestThreads(env, ids[0])
	in.ToolId = ""
	in.ThreadStarts[0].Model = "auto"
	if _, err := submitProjectRequest(t, env, in, "start-auto"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if len(children) != 1 || children[0].Model != "" || children[0].Effort != "" || children[0].ToolId != "codex" {
		t.Fatalf("new worker reverted to the parent model: %v", children)
	}
	assertAutoChild(t, g, children[0].SessionId)
}

func TestProjectProposalMixedVerification(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"prompt": "Research the source"}, map[string]any{"prompt": "Edit the source", "use_worktree": true})
	g.toolExecHook = proposalTestHook
	start, err := submitProjectRequest(t, env, startTestThreads(env, ids...), "batch")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if err := os.WriteFile(filepath.Join(env.project.Dir, "solir.yaml"), []byte("scripts:\n  verify: check\n"), 0600); err != nil {
		t.Fatal(err)
	}
	parent := requireSessionSnapshot(t, g, env.mainID)
	readID, editID := g.orch.Proposal(ids[0]).ChildSessionId, g.orch.Proposal(ids[1]).ChildSessionId
	if readID == "" || editID == "" || requireSessionSnapshot(t, g, readID).WorktreePath != "" || requireSessionSnapshot(t, g, editID).WorktreePath == "" {
		t.Fatalf("unexpected mixed dispatch %v", g.orch.ListAllSubagents())
	}
	wave := orchestration.Wake{
		ProjectID: env.project.Id, ParentSessionID: parent.Id, WaveID: start.RunId, Reason: orchestration.WakePolicyAllDone,
		Summaries: []orchestration.Summary{{ThreadID: readID, RunID: g.runSnapshot(readID).GetRunId(), Status: "done", OutputTail: "read evidence"}, {ThreadID: editID, RunID: g.runSnapshot(editID).GetRunId(), ExpectsChanges: true, Status: "done"}},
	}
	check, err := g.waveVerification(parent, wave)
	if err != nil || check == nil || len(check.wave.Summaries) != 1 || check.wave.Summaries[0].ThreadID != editID || !strings.Contains(check.readOnlyReports, "read evidence") {
		t.Fatalf("lost review boundary: %v, %v", check, err)
	}
	wave.Summaries[0].ExpectsChanges = true
	if _, err = g.waveVerification(parent, wave); err == nil {
		t.Fatal("a report changed its approved role")
	}
	wave.Summaries[0].ExpectsChanges = false
	wave.Summaries[0].Status = "failed"
	if _, err = g.waveVerification(parent, wave); err == nil {
		t.Fatal("failed reader ignored in integration")
	}
	wave.Summaries[0].Status = "done"
	editFixtureSession(t, g, editID, func(session *clefpb.Session) {
		session.WorktreePath = ""
	})
	if _, err = g.waveVerification(parent, wave); err == nil {
		t.Fatal("missing edit worktree treated as read-only")
	}
}

func TestProjectProposalChildMovedBeforeStart(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		ProjectId: env.project.Id, ParentSessionId: env.mainID, ToolId: "codex", Title: "Existing edit", UseWorktree: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	input := map[string]any{"thread_id": child.Id, "prompt": "Continue editing", "use_worktree": true}
	id := suggestTestThreads(t, env, "suggest", input)[0]
	start := startTestThreads(env, id)
	editFixtureSession(t, g, child.Id, func(session *clefpb.Session) {
		session.ExecutionEnv = clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH
	})
	if _, err := submitProjectRequest(t, env, start, "moved"); err == nil {
		t.Fatal("accepted a remote child")
	}
	editFixtureSession(t, g, child.Id, func(session *clefpb.Session) {
		session.ExecutionEnv = child.ExecutionEnv
		session.WorktreePath = ""
	})
	if _, err := submitProjectRequest(t, env, start, "missing"); err == nil {
		t.Fatal("accepted an edit without an isolated worktree")
	}
	if g.orch.Proposal(id).Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING || len(g.ledger.ActiveWaves) != 0 {
		t.Fatal("moved thread consumed a proposal")
	}
}

func TestProjectProposalReadOnlySummarizesWithVerifyConfigured(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	if err := os.WriteFile(filepath.Join(env.project.Dir, "solir.yaml"), []byte("scripts:\n  verify: check\n"), 0600); err != nil {
		t.Fatal(err)
	}
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"prompt": "Research the source"})
	var reviews int
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId == env.mainID && req.WorkspaceMode == "read" {
			reviews++
		}
		return proposalTestHook(ctx, req)
	}
	if _, err := submitProjectRequest(t, env, startTestThreads(env, ids...), "read-only"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if reviews != 1 || requireSessionSnapshot(t, g, env.mainID).VerifiedChange != nil {
		t.Fatalf("expected one read-only summary, got %d", reviews)
	}
}
