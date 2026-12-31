package clef

import (
	"encoding/json"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestWorkspaceContinuationRequiresIdleOwnedChild(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	other := createNamedWorkspace(t, env)
	g.turnModes.Store(env.mainID, workspaceMode)
	g.turnModes.Store(other.Id, workspaceMode)
	defer g.beginSessionRun(env.mainID, "wave")()
	defer g.beginSessionRun(other.Id, "other-wave")()
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		ProjectId: env.project.Id, ParentSessionId: env.mainID, WorkspaceId: env.mainID, Title: "Writer", ToolId: "codex",
	})
	if err != nil {
		t.Fatal(err)
	}
	assignment := orchestration.Assignment{ParentRunID: "wave", ThreadID: child.Id, UseWorktree: true}
	if err = g.validateReuseThreadEligibility(env.mainID, child, assignment); err != nil {
		t.Fatal(err)
	}
	end := g.beginSessionRun(child.Id, "current")
	if g.validateReuseThreadEligibility(env.mainID, child, assignment) == nil {
		t.Fatal("resumed busy worker")
	}
	end()
	child.PendingApproval = true
	if g.validateReuseThreadEligibility(env.mainID, child, assignment) == nil {
		t.Fatal("resumed pending approval")
	}
	child.PendingApproval = false
	assignment.ParentRunID = "retired"
	if g.validateReuseThreadEligibility(env.mainID, child, assignment) == nil {
		t.Fatal("resumed on stale coordinator run")
	}
	assignment.ParentRunID = "other-wave"
	if g.validateReuseThreadEligibility(other.Id, child, assignment) == nil {
		t.Fatal("resumed a sibling's worker")
	}
	raw, err := json.Marshal(map[string]string{"thread_id": child.Id})
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"project_inspect_thread", "project_stop_thread"} {
		if _, err := g.executeThreadCoordinatorTool(t.Context(), env.project.Id, other.Id, name, raw); err == nil {
			t.Fatalf("%s crossed workspace ownership", name)
		}
	}
	if g.sessionStatus(child.Id) == "stopped" {
		t.Fatal("unrelated worker was stopped")
	}
}
