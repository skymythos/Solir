package clef

import (
	"context"
	"errors"
	"strings"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestProjectConversationAnswersWithoutDispatch(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	const decision = "Support the current Safari release."
	if _, err := g.projects.WriteProjectMemory(env.project.Id, decision, ""); err != nil {
		t.Fatal(err)
	}
	g.toolExecHook = func(_ context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		_, prompt, tools, _, _, _, err := g.turnContext(req)
		if err != nil {
			return parsedCLIOutput{}, err
		}
		if strings.Count(prompt, decision) != 1 || !strings.Contains(prompt, "without starting a thread") {
			return parsedCLIOutput{}, errors.New("missing direct answer guidance or ambiguous project context")
		}
		if len(tools) != 1 || tools["solir-coordinator"] == nil || g.allowDispatchTool(req.SessionId, "project_memory_write") {
			return parsedCLIOutput{}, errors.New("unexpected tool scope")
		}
		return parsedCLIOutput{Text: decision}, nil
	}
	req := &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "claude", WorkspaceMode: "coordinate", Prompt: "Which browser should we support?"}
	receipt, err := submitProjectRequest(t, env, req, "browser")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if !completedRun(g.runSnapshot(env.mainID), receipt.RunId) || g.lastSessionOutput(env.mainID) != decision {
		t.Fatalf("question failed: %s", g.lastSessionOutput(env.mainID))
	}
	ledger := g.coordinationSnapshot()
	if len(ledger.ActiveWaves)+len(ledger.Pending)+len(g.orch.ListAllSubagents()) != 0 {
		t.Fatal("an answer with no assignment left pending work")
	}
}

func TestProjectConversationScopedContinuity(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	const decision = "Legacy test requirement"
	if _, err := g.projects.WriteProjectMemory(env.project.Id, decision, ""); err != nil {
		t.Fatal(err)
	}
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		ProjectId: env.project.Id, ParentSessionId: env.mainID, ToolId: "claude", Title: "Safari issue " + env.coordCfg.Token,
	})
	if err != nil {
		t.Fatal(err)
	}
	other, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		ProjectId: env.project.Id, ToolId: "claude", Title: "Independent work",
	})
	if err != nil {
		t.Fatal(err)
	}
	g.turnModes.Store(env.mainID, "coordinate")
	req := &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "gemini", WorkspaceMode: "coordinate"}
	read := func(id string) string {
		t.Helper()
		defer g.beginSessionRun(env.mainID, id)()
		_, prompt, _, _, _, _, err := g.turnContext(req)
		if err != nil {
			t.Fatal(err)
		}
		return prompt
	}
	prompt := read("followup")
	if !strings.Contains(prompt, "thread_id="+child.Id) || !strings.Contains(prompt, "compatible idle child") {
		t.Fatal("missing scoped follow-up target")
	}
	for _, forbidden := range []string{env.coordCfg.Token, other.Id, "coordinator-call", "project_memory_write", proposalTool} {
		if strings.Contains(prompt, forbidden) {
			t.Fatal("active coordinator advertised unrelated work, a secret or an unavailable tool")
		}
	}
	appendReviewedTurn(t, env, "reviewed", req.ToolId)
	next := read("after-review")
	if strings.Contains(next, decision) || strings.Contains(next, child.Id) {
		t.Fatal("reviewed handoff inherited a prior decision or thread")
	}
}
