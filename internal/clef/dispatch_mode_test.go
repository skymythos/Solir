package clef

import (
	"strings"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestDispatchModeProjectMainSession(t *testing.T) {
	env := newWaveTestEnv(t)
	sess := env.gw.sessionSnapshot(env.mainID)
	if sess == nil || sess.GetId() == "" || sess.GetId() != env.mainID || sess.GetProjectId() != env.project.GetId() {
		t.Fatalf("expected project main session, got %v", sess)
	}

	req := &clefpb.SendPromptRequest{
		SessionId:     sess.GetId(),
		ToolId:        sess.GetToolId(),
		WorkspaceMode: "coordinate",
	}
	if err := env.gw.validateTurnSelection(req, sess); err != nil {
		t.Errorf("project main session coordinate mode: expected nil error, got %v", err)
	}

	req.WorkspaceMode = "write"
	if err := env.gw.validateTurnSelection(req, sess); err == nil || !strings.Contains(err.Error(), "editing requires an independent project thread") {
		t.Errorf("project main session write mode: expected error containing %q, got %v", "editing requires an independent project thread", err)
	}
}

func TestDispatchModeProjectChildSession(t *testing.T) {
	env := newWaveTestEnv(t)
	var child clefpb.Session
	callGatewayTestRPC(t, env.clientPipe, "dispatch-child", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:           "Dispatch mode child",
		ProjectId:       env.project.GetId(),
		ParentSessionId: env.mainID,
		ToolId:          "claude",
	}, &child)
	if child.GetId() == "" || child.GetId() == env.mainID || child.GetProjectId() != env.project.GetId() {
		t.Fatalf("expected independent project child session, got %v", &child)
	}

	sess := &child
	req := &clefpb.SendPromptRequest{
		SessionId:     sess.GetId(),
		ToolId:        sess.GetToolId(),
		WorkspaceMode: "coordinate",
	}
	if err := env.gw.validateTurnSelection(req, sess); err == nil || !strings.Contains(err.Error(), "dispatch requires the project coordinator") {
		t.Errorf("project child session coordinate mode: expected error containing %q, got %v", "dispatch requires the project coordinator", err)
	}

	for _, mode := range []string{"write", "read", "discuss"} {
		req.WorkspaceMode = mode
		if err := env.gw.validateTurnSelection(req, sess); err != nil {
			t.Errorf("project child session %q mode: expected nil error, got %v", mode, err)
		}
	}

	req.WorkspaceMode = "unknown"
	if err := env.gw.validateTurnSelection(req, sess); err == nil || !strings.Contains(err.Error(), "invalid workspace mode") {
		t.Errorf("project child session unknown mode: expected error containing %q, got %v", "invalid workspace mode", err)
	}
}

func TestDispatchModeStandaloneSession(t *testing.T) {
	env := newWaveTestEnv(t)
	sess := &clefpb.Session{
		Id:        "dispatch-standalone",
		ProjectId: "",
		ToolId:    "claude",
	}
	req := &clefpb.SendPromptRequest{
		SessionId:     sess.GetId(),
		ToolId:        sess.GetToolId(),
		WorkspaceMode: "coordinate",
	}
	if err := env.gw.validateTurnSelection(req, sess); err == nil || !strings.Contains(err.Error(), "dispatch requires the project coordinator") {
		t.Errorf("standalone session coordinate mode: expected error containing %q, got %v", "dispatch requires the project coordinator", err)
	}
}

func TestDispatchModeEmptyEditNeedsReview(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.setSessionRunStatus(env.mainID, "done")
	edit := g.collectThreadSummary(t.Context(), env.mainID, nil, true)
	if edit.Status != "blocked" || edit.Error == "" {
		t.Fatalf("missing change accepted: %+v", edit)
	}
	research := g.collectThreadSummary(t.Context(), env.mainID, nil, false)
	if research.Status != "done" || research.Error != "" {
		t.Fatal(research)
	}
}
