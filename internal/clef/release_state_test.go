package clef

import (
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestExpiredAssignmentCannotResume(t *testing.T) {
	g := &Gateway{ledger: orchestration.NewLedger()}
	req := &clefpb.SendPromptRequest{SessionId: "child"}
	p := orchestration.Assignment{WaveID: "wave", ThreadID: req.SessionId}
	approved := &clefpb.SubagentActivity{Id: "approved"}
	reject := func() {
		t.Helper()
		r, err := g.reserveThread("project", "parent", p, approved)
		if err == nil || g.guardDispatch(r, "run", req, agentRun{}) == nil {
			t.Fatal("a missing assignment was allowed to continue")
		}
	}
	reject()
	w := &orchestration.Wave{WaveID: p.WaveID, ParentSessionID: "parent", ProjectID: "project", Approved: true}
	g.ledger.ActiveWaves[w.WaveID] = w
	reject()
	w.Slots = []orchestration.Slot{{Key: approved.Id, ThreadID: req.SessionId}}
	if _, err := g.reserveThread("project", "parent", p, approved); err != nil {
		t.Fatal(err)
	}
}

func TestMissingRepairGrantIsUnavailable(t *testing.T) {
	g := &Gateway{}
	g.decisions.grants = map[string]*repairAuthorization{"absent": nil, "unrelated": {peer: &peerConn{}}}
	if g.repairGrant("absent") != nil || !g.repairSpent(nil) || !g.repairSpent(&repairAuthorization{}) {
		t.Fatal("incomplete authorization reached the repair ledger")
	}
	g.dropPeerRepairs(&peerConn{})
	if len(g.decisions.grants) != 1 || g.decisions.grants["unrelated"] == nil {
		t.Fatal("disconnect failed to preserve another peer's grant")
	}
	g.decisions.replaceGrant("unrelated", nil)
	if len(g.decisions.grants) != 0 {
		t.Fatal("revoked grant retained")
	}
}

func TestMissingProjectCannotStageWorkspace(t *testing.T) {
	g := &Gateway{}
	sess := &clefpb.Session{Id: "workspace", ProjectId: "deleted", Branch: "work"}
	if err := g.registerWorkspaceSession(t.Context(), sess); err == nil || sess.WorkspaceId != "" || sess.WorktreePath != "" {
		t.Fatal("workspace initialized without a project")
	}
}
