package clef

import (
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestWorkspaceSendRequiresLocalCoordinator(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	req := &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "claude", WorkspaceMode: workspaceMode, Prompt: "Edit guide"}
	if _, err := g.sendRoutedPrompt(t.Context(), nil, req, "nonlocal", nil); err == nil {
		t.Fatal("unbound workspace submission")
	}
	s := requireSessionSnapshot(t, g, env.mainID)
	s.ParentSessionId = "other"
	if err := g.validateWorkspaceMode(req, s); err == nil {
		t.Fatal("child claimed coordinator mode")
	}
	s.ParentSessionId = ""
	req.ToolId = "unknown"
	if err := g.validateWorkspaceMode(req, s); err == nil {
		t.Fatal("unsupported workspace runtime")
	}
}
