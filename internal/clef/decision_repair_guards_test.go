package clef

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	gh "github.com/SkyMythos-ai/skybot/internal/plugins/github"
)

func (f *repairFlow) selectPermission(t *testing.T, mode string) {
	t.Helper()
	change := &clefpb.AgentPermissionChange{ToolId: "claude", SessionId: f.env.mainID, Mode: mode,
		Revision: requireGuardianSnapshot(t, f.env.gw).Revision, ConfirmFull: mode == auth.AgentFull}
	var policy clefpb.GuardianPolicy
	callGatewayTestRPC(t, f.conn, "permission-"+mode, clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY, &clefpb.GuardianPolicy{Change: change}, &policy)
	if policy.AgentModes["claude:"+f.env.mainID] != mode {
		t.Fatal("failed to change the workspace permission")
	}
}

func requireRunSnapshot(t *testing.T, g *Gateway, id string) *clefpb.TurnEvent {
	t.Helper()
	run := g.runSnapshot(id)
	if run == nil || run.RunId == "" {
		t.Fatalf("missing run snapshot for session %q", id)
	}
	return run
}

func TestDecisionRepairGuards(t *testing.T) {
	f := newRepairFlow(t)
	g := f.env.gw
	var reader string
	for _, child := range g.orch.ListAllSubagents() {
		if child.ToolId == "codex" {
			reader = child.ChildSessionId
		}
	}
	if reader == "" || g.completedWriter(requireSessionSnapshot(t, g, reader)) {
		t.Fatal("read-only sibling became eligible")
	}
	f.policy(t, models.Active, true)
	grant := g.repairGrant(f.env.project.Id)
	if grant == nil {
		t.Fatal("missing repair grant before validation")
	}
	original := f.event()
	other := original
	other.SessionID = reader
	f.offer(t, other)
	other = original
	other.Kind = "untrusted"
	f.offer(t, other)
	if f.judge.calls.Load() != 0 || f.checks.Load() != 0 {
		t.Fatal("unexpected candidate was sent")
	}
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	if !errors.Is(g.handleRepairCandidate(canceled, original), context.Canceled) {
		t.Fatal("canceled event was considered")
	}
	if err := os.WriteFile(filepath.Join(f.dir, "local-only.txt"), []byte("local"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := g.handleRepairCandidate(t.Context(), original); err == nil {
		t.Fatal("dirty workspace was admitted")
	}
	if err := os.Remove(filepath.Join(f.dir, "local-only.txt")); err != nil {
		t.Fatal(err)
	}
	stale := errors.New("head changed")
	original.Recheck = func(context.Context) error { return stale }
	if err := g.handleRepairCandidate(t.Context(), original); !errors.Is(err, stale) {
		t.Fatalf("a transient pre-admission rejection was never checked again: %v", err)
	}
	if g.repairSpent(grant) || f.judge.calls.Load() != 2 || requireRunSnapshot(t, g, f.child).RunId != f.first {
		t.Fatal("failed validation consumed a repair or changed the writer")
	}
	f.selectPermission(t, auth.AgentAuto)
	changed := f.event()
	changed.Kind = gh.RepairCheck
	if err := g.handleRepairCandidate(t.Context(), changed); err == nil && f.checks.Load() != 0 {
		t.Fatal("changed permission reached a remote operation")
	}
	if g.repairSpent(grant) || requireRunSnapshot(t, g, f.child).RunId != f.first {
		t.Fatal("stale permission was used")
	}
	f.policy(t, models.Off, false)
	f.offer(t, f.event())
	if g.repairGrant(f.env.project.Id) != nil || f.judge.calls.Load() != 2 {
		t.Fatal("revoke did not disable admission")
	}
	assertCommandProof(t, f.dir, 1)
}

func TestDecisionRepairRevocation(t *testing.T) {
	f := newRepairFlow(t)
	g := f.env.gw
	f.policy(t, models.Active, true)
	a := g.repairGrant(f.env.project.Id)
	if a == nil {
		t.Fatal("missing repair grant before revocation")
	}
	e := f.event()
	e.Recheck = func(context.Context) error {
		g.ApplyHostSecrets(map[string]string{MaasSecretKey(continuityProviderID): "rotated-key"}, nil)
		return nil
	}
	if err := g.handleRepairCandidate(t.Context(), e); !errors.Is(err, errRepairStale) {
		t.Fatalf("rotated authority did not stop a pending repair: %v", err)
	}
	if g.repairSpent(a) || requireRunSnapshot(t, g, f.child).RunId != f.first {
		t.Fatal("revoked authority consumed a repair")
	}
	g.ApplyHostSecrets(map[string]string{MaasSecretKey(continuityProviderID): continuityProviderKey}, nil)
	if g.repairEnabled(f.child, decisionTestPR, f.head) || len(g.maasStatePB().RepairGrants) != 0 {
		t.Fatal("restoring the original key restored its prior grant")
	}
	f.policy(t, models.Active, true)
	a = g.repairGrant(f.env.project.Id)
	if a == nil {
		t.Fatal("could not explicitly reauthorize after key rotation")
	}
	if err := f.conn.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-a.peer.disconnected:
	case <-t.Context().Done():
		t.Fatal("host disconnect not observed")
	}
	if a.connected() || g.repairEnabled(f.child, decisionTestPR, f.head) || len(g.maasStatePB().RepairGrants) != 0 {
		t.Fatal("repair retained after host disconnect")
	}
}
