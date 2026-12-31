package clef

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func appendReviewedTurn(t *testing.T, env *waveTestEnv, id, tool string) {
	t.Helper()
	g := env.gw
	in := &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: tool, WorkspaceMode: proposeMode, HandoffContext: "Only the new request"}
	_, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: env.mainID, ProjectID: env.project.Id, CLI: tool, Type: sessionlog.EventChatPrompt,
		BlockID: "blk-u-" + id, BlockKind: sessionlog.BlockText, Payload: map[string]string{"role": "user", "content": "New discussion"},
		Run: g.acceptedFact(id, in),
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{sessionlog.RunRunning, sessionlog.RunDone} {
		if err = g.appendPhase(env.mainID, id, status); err != nil {
			t.Fatal(err)
		}
	}
	editFixtureSession(t, g, env.mainID, func(session *clefpb.Session) {
		session.ToolId = tool
	})
}

func TestProjectProposalChildAfterHandoff(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	const previous = "Private previous decision"
	if _, err := g.projects.WriteProjectMemory(env.project.Id, previous, ""); err != nil {
		t.Fatal(err)
	}
	appendReviewedTurn(t, env, "reviewed", "claude")
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"title": "Inspect", "prompt": "Inspect the new request"})
	var first string
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId != env.mainID {
			_, prompt, _, _, _, _, err := g.turnContext(req)
			if err != nil {
				return parsedCLIOutput{}, err
			}
			first = prompt
		}
		return proposalTestHook(ctx, req)
	}
	if _, err := submitProjectRequest(t, env, startTestThreads(env, ids...), "start"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	child := g.orch.Proposal(ids[0]).ChildSessionId
	if child == "" || strings.Contains(first, previous) {
		t.Fatal("project decisions reached the new worker")
	}
	if g.cfg.Sessions.History(child).Reviewed == "" {
		t.Fatal("child did not retain its own handoff boundary")
	}
	for _, mode := range []string{"read", "write", ""} {
		req := &clefpb.SendPromptRequest{SessionId: child, ToolId: "claude", WorkspaceMode: mode}
		_, prompt, _, _, cfg, _, err := g.turnContext(req)
		if err != nil || strings.Contains(prompt+cfg.SystemPrompt, previous) {
			t.Fatalf("child turn %q leaked project knowledge: %v", mode, err)
		}
	}
	if err := g.authorizeCoordinatorSessionScope(env.project.Id, child, "project_memory_read"); err == nil {
		t.Fatal("handed-off child could reread project memory")
	}
}

func completedProposalWave(t *testing.T, env *waveTestEnv, write bool) orchestration.Wake {
	t.Helper()
	g := env.gw
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"prompt": "Private assignment", "use_worktree": write})
	g.toolExecHook = proposalTestHook
	receipt, err := submitProjectRequest(t, env, startTestThreads(env, ids...), "start")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	child := g.orch.Proposal(ids[0]).ChildSessionId
	if child == "" {
		t.Fatal("missing approved child")
	}
	return orchestration.Wake{
		ProjectID: env.project.Id, ParentSessionID: env.mainID, WaveID: receipt.RunId, Reason: orchestration.WakePolicyAllDone,
		Summaries: []orchestration.Summary{{ThreadID: child, RunID: g.runSnapshot(child).GetRunId(), ExpectsChanges: write, Status: sessionlog.RunDone, OutputTail: "Private result"}},
	}
}

func TestProjectProposalWaveReceiverChange(t *testing.T) {
	env := newWaveTestEnv(t)
	wave := completedProposalWave(t, env, false)
	parent := requireSessionSnapshot(t, env.gw, env.mainID)
	t.Setenv("SOLIR_MAGPIE_MODEL", "codex/changed-destination")
	if _, err := env.gw.waveVerification(parent, wave); err == nil {
		t.Fatal("unchanged thread history authorized a different receiver")
	}
}

func TestProjectProposalReadWakeupAfterHandoff(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	wave := completedProposalWave(t, env, false)
	parent := requireSessionSnapshot(t, g, env.mainID)
	end := g.beginSessionRun(wave.Summaries[0].ThreadID, "new-read")
	defer end()
	if v, err := g.waveVerification(parent, wave); err != nil || v != nil {
		t.Fatalf("a new read masked the captured report: %v", err)
	}
	called := false
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		called = true
		return proposalTestHook(ctx, req)
	}
	release := make(chan struct{})
	done, err := g.cfg.Loop.Enqueue(t.Context(), parent.Id, func(ctx context.Context) error {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-release:
		}
		return g.runWakeup(ctx, parent, wave, "wake", &clefpb.SendPromptRequest{SessionId: parent.Id, ToolId: parent.ToolId, Prompt: "Private result", WorkspaceMode: "read"})
	})
	if err != nil {
		t.Fatal(err)
	}
	appendReviewedTurn(t, env, "switch", "codex")
	close(release)
	if err = <-done; err == nil || called {
		t.Fatal("old wakeup reached the next receiver")
	}
	if _, err = g.waveVerification(requireSessionSnapshot(t, g, env.mainID), wave); err == nil {
		t.Fatal("a late completion crossed the handoff")
	}
	appendReviewedTurn(t, env, "return", "claude")
	if _, err = g.waveVerification(parent, wave); err == nil {
		t.Fatal("returning to the old receiver reopened prior history")
	}
}

func TestProjectProposalEditVerificationAfterHandoff(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	wave := completedProposalWave(t, env, true)
	parent := requireSessionSnapshot(t, g, env.mainID)
	if err := os.WriteFile(filepath.Join(env.project.Dir, "solir.yaml"), []byte("scripts:\n  verify: check\n"), 0600); err != nil {
		t.Fatal(err)
	}
	v, err := g.waveVerification(parent, wave)
	if err != nil || v == nil || !strings.Contains(v.request, "Private assignment") {
		t.Fatalf("missing scoped request: %v", err)
	}
	wave.Summaries[0].RunID = "replaced-edit"
	if _, err = g.waveVerification(parent, wave); err == nil {
		t.Fatal("a superseded edit was accepted")
	}
	appendReviewedTurn(t, env, "same-tool-new-context", "claude")
	if stale, err := g.verificationFor(parent, wave); err != nil || stale != nil {
		t.Fatalf("verification reopened an older raw request: %v", err)
	}
	if err = g.verifyDispatchedWave(t.Context(), v); err == nil || !strings.Contains(err.Error(), "history changed") {
		t.Fatalf("verification did not stop at the reviewed boundary: %v", err)
	}
}

func TestProjectProposalScopedThreadReads(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	secret := env.coordCfg.Token
	const escaped = "private-quoted-\\\"key&value"
	g.secrets.Apply(map[string]string{"example": escaped}, nil)
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: env.project.Id, ParentSessionId: env.mainID, ToolId: "claude", Title: "Allowed " + secret + " " + escaped})
	if err != nil {
		t.Fatal(err)
	}
	g.turnModes.Store(env.mainID, proposeMode)
	defer g.beginSessionRun(env.mainID, "suggest")()
	defer g.beginSessionRun(child.Id, "busy")()
	g.setSessionLastOutput(child.Id, "Visible "+secret+" "+escaped)
	invalid := []*clefpb.Session{
		{Id: "archived", Archived: true}, {Id: "ssh", ExecutionEnv: clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH},
		{Id: "side", SideChat: true}, {Id: "unrelated", ParentSessionId: "someone-else"},
		{Id: "wrong-workspace", WorktreeMode: "worktree", WorktreePath: t.TempDir()},
		{Id: "mismatched", WorktreeMode: "direct", WorktreePath: t.TempDir()},
	}
	for _, s := range invalid {
		s.ProjectId = env.project.Id
		s.Title = "Hidden " + s.Id
		if s.ParentSessionId == "" {
			s.ParentSessionId = env.mainID
		}
		g.stateMu.Lock()
		g.sessionsMeta[s.Id] = s
		g.stateMu.Unlock()
		if _, err := inspectProposalChild(t, env, s.Id); err == nil {
			t.Fatalf("inspection accepted %s", s.Id)
		}
	}
	cfg, _, err := g.prepareCoordinatorForRun(env.mainID)
	if err != nil {
		t.Fatal(err)
	}
	list, err := g.executeCoordinatorTool(t.Context(), env.project.Id, env.mainID, "project_list_threads", nil)
	if err != nil {
		t.Fatal(err)
	}
	for index, text := range []string{cfg.SystemPrompt, list.Content[0].Text} {
		if !strings.Contains(text, child.Id) || strings.Contains(text, "Hidden") || strings.Contains(text, secret) || strings.Contains(text, "private-quoted-") {
			t.Errorf("response %d, contains child %t, hidden %t, secret %t", index, strings.Contains(text, child.Id), strings.Contains(text, "Hidden"), strings.Contains(text, secret))
		}
	}
	text, err := inspectProposalChild(t, env, child.Id)
	if err != nil || !strings.Contains(text, "Visible") || strings.Contains(text, secret) || strings.Contains(text, "private-quoted-") {
		t.Fatalf("busy thread inspection failed: %v", err)
	}
}

func inspectProposalChild(t *testing.T, env *waveTestEnv, id string) (string, error) {
	t.Helper()
	raw, err := json.Marshal(map[string]string{"thread_id": id})
	if err != nil {
		t.Fatal(err)
	}
	result, err := env.gw.executeCoordinatorTool(t.Context(), env.project.Id, env.mainID, "project_inspect_thread", raw)
	if err != nil {
		return "", err
	}
	return result.Content[0].Text, nil
}

func TestProjectProposalReadReuseRequiresCleanWorktree(t *testing.T) {
	env := newWaveTestEnv(t)
	child, err := env.gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: env.project.Id, ParentSessionId: env.mainID, ToolId: "claude", Title: "Editing", UseWorktree: true})
	if err != nil {
		t.Fatal(err)
	}
	read := orchestration.Assignment{ThreadID: child.Id}
	if _, err = env.gw.proposedTarget(env.project.Id, env.mainID, read); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(child.WorktreePath, "before.txt"), []byte("Unrelated"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = env.gw.proposedTarget(env.project.Id, env.mainID, read); err == nil {
		t.Fatal("read-only work inherited existing edits")
	}
	write := read
	write.UseWorktree = true
	if _, err = env.gw.proposedTarget(env.project.Id, env.mainID, write); err != nil {
		t.Fatal(err)
	}
	wrong := proto.CloneOf(child)
	wrong.Id = "wrong"
	if env.gw.visibleProposalChild(wrong, env.mainID) {
		t.Fatal("thread accepted a different workspace")
	}
}

func TestProjectProposalReadEvidenceIsCaptured(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: env.project.Id, ParentSessionId: env.mainID, ToolId: "claude", Title: "Review", UseWorktree: true})
	if err != nil {
		t.Fatal(err)
	}
	ids := suggestTestThreads(t, env, "suggest", map[string]any{"thread_id": child.Id, "prompt": "Inspect the clean checkout"})
	g.toolExecHook = proposalTestHook
	receipt, err := submitProjectRequest(t, env, startTestThreads(env, ids...), "start")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if g.orch.Proposal(ids[0]).ChildSessionId != child.Id {
		t.Fatal("the read did not reuse the clean checkout")
	}
	wave := orchestration.Wake{
		ProjectID: env.project.Id, ParentSessionID: env.mainID, WaveID: receipt.RunId, Reason: orchestration.WakePolicyAllDone,
		Summaries: []orchestration.Summary{{ThreadID: child.Id, RunID: g.runSnapshot(child.Id).GetRunId(), Status: sessionlog.RunDone}},
	}
	if err = os.WriteFile(filepath.Join(child.WorktreePath, "later.txt"), []byte("Later private changes"), 0600); err != nil {
		t.Fatal(err)
	}
	defer g.beginSessionRun(child.Id, "later-read")()
	parent := requireSessionSnapshot(t, g, env.mainID)
	req := &clefpb.SendPromptRequest{SessionId: parent.Id, ToolId: parent.ToolId, Prompt: "Captured report", WorkspaceMode: "read"}
	if err = g.runWakeup(t.Context(), parent, wave, "wake", req); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(req.Prompt, "later.txt") || strings.Contains(req.Prompt, "Later private changes") {
		t.Fatal("read report included changes from the next run")
	}
}
