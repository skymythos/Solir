package clef

import (
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestApprovedChildChangedReceiver(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		ProjectId: env.project.Id, ParentSessionId: env.mainID, ToolId: "codex", Title: "Existing",
	})
	if err != nil {
		t.Fatal(err)
	}
	event := g.dispatchedPrompt(child, "previous", "codex", "Read the previous thread")
	event.Run = &sessionlog.RunFact{ID: "previous", Tool: "codex", Receiver: "previous destination", Status: sessionlog.RunAccepted, Mode: "read"}
	if _, _, err := g.recordUserEvent(event); err != nil {
		t.Fatal(err)
	}
	if err := g.appendPhase(child.Id, "previous", "running"); err != nil {
		t.Fatal(err)
	}
	if err := g.appendPhase(child.Id, "previous", sessionlog.RunDone); err != nil {
		t.Fatal(err)
	}
	req := &clefpb.SendPromptRequest{SessionId: child.Id, ToolId: "codex", WorkspaceMode: "read", Prompt: "Inspect current changes"}
	dispatch := orchestration.Assignment{Approved: true, ThreadID: child.Id, CLI: "codex"}
	err = g.recordChildDispatch(t.Context(), child, env.mainID, "next", dispatch, req)
	if err == nil || err.Error() != requiredHandoff().Error() {
		t.Fatalf("changed destination accepted: %v", err)
	}
	if _, held := g.admissions.Load(child.Id); held || g.cfg.Sessions.History(child.Id).Latest.ID != "previous" {
		t.Fatal("rejected approval modified the thread or kept its admission")
	}
}

func TestApprovedChildRecovery(t *testing.T) {
	store := orchestration.New()
	running := clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING
	completed := clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED
	for _, activity := range []*clefpb.SubagentActivity{
		{Id: "active", ChildSessionId: "child", RunId: "run", Status: running},
		{Id: "done", ChildSessionId: "done", RunId: "run2", Status: completed},
		{Id: "nested", RunId: "nested-run", Status: running},
	} {
		activity.ParentSessionId = "main"
		store.UpsertSubagent(activity)
	}
	recovered := orchestration.New()
	recovered.ImportSubagents(store.ExportSubagents())
	if len(recovered.ListAllSubagents()) != 3 {
		t.Fatal("activities not recovered")
	}
	for _, activity := range recovered.ListAllSubagents() {
		want := running
		switch activity.Id {
		case "active":
			want = clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
		case "done":
			want = completed
		}
		if activity.Status != want {
			t.Fatalf("bad recovery: %v", activity)
		}
	}
}
