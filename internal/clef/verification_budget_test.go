package clef

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func verificationBudgetFixture(t *testing.T, env *waveTestEnv) *verificationRun {
	t.Helper()
	repo := env.project.GetDir()
	if err := os.WriteFile(filepath.Join(repo, "solir.yaml"), []byte("scripts:\n  verify: check\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := hooks.LoadProjectConfig(repo)
	if err != nil {
		t.Fatal(err)
	}
	return &verificationRun{
		parent: requireSessionSnapshot(t, env.gw, env.mainID), repo: repo, script: cfg.NamedScripts[0],
		wave: orchestration.Wake{
			ProjectID: env.project.GetId(), ParentSessionID: env.mainID, WaveID: "run-check", RepairLimit: 2,
			Summaries: []orchestration.Summary{{ThreadID: "child", RunID: "edit", Status: runBlocked, Error: emptyDelivery, ExpectsChanges: true}},
		},
	}
}

func TestVerificationNoFreeEmptyRetry(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		t.Error("dispatched an edit after exhausting the allowance")
		return parsedCLIOutput{}, errors.New("unexpected execution")
	}
	v := verificationBudgetFixture(t, env)
	for _, used := range []int{0, 1, 2} {
		v.wave.RepairLimit, v.wave.RepairsUsed = used, used
		if err := g.verifyWave(t.Context(), v); !errors.Is(err, orchestration.ErrRepairAllowance) {
			t.Fatalf("empty delivery with %d of %d used: %v", used, used, err)
		}
		if err := g.returnToThread(t.Context(), v, "child", "test failure", nil); !errors.Is(err, orchestration.ErrRepairAllowance) {
			t.Fatalf("ordinary repair with %d of %d used: %v", used, used, err)
		}
	}
	v.wave.RepairsUsed, v.wave.RepairLimit = 0, 2
	g.asyncMu.Lock()
	g.ledger.Policies[v.wave.ProjectID] = orchestration.Override{Revision: 1, Limits: &clefpb.CoordinationLimits{Repairs: new(uint32(0))}}
	g.asyncMu.Unlock()
	if err := g.verifyWave(t.Context(), v); !errors.Is(err, orchestration.ErrRepairAllowance) {
		t.Fatalf("policy tightened to zero: %v", err)
	}
	g.asyncMu.Lock()
	delete(g.ledger.Policies, v.wave.ProjectID)
	g.asyncMu.Unlock()
	if err := g.verifyWave(t.Context(), v); !errors.Is(err, orchestration.ErrRepairAllowance) {
		t.Fatalf("policy increase enlarged a prior grant: %v", err)
	}
}

func TestVerificationApprovalDescribesActualBudget(t *testing.T) {
	v := &verificationRun{wave: orchestration.Wake{RepairLimit: 5}}
	if !strings.Contains(v.approvalScope(), "without automatic edits") {
		t.Fatal("manual verification requested automated edits")
	}
	v.wave.Summaries = []orchestration.Summary{{ThreadID: "child", Status: sessionlog.RunDone}}
	v.wave.RepairsUsed = 2
	scope := v.approvalScope()
	for _, text := range []string{"up to 3", "no changes", "failed attempts"} {
		if !strings.Contains(scope, text) {
			t.Fatalf("approval did not disclose %q in %q", text, scope)
		}
	}
	v.wave.RepairsUsed = 5
	if !strings.Contains(v.approvalScope(), "without automatic edits") {
		t.Fatal("exhausted approval offered more edits")
	}
}

func TestVerificationEmptyRetryRequiresCurrentAuthorization(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	v := verificationBudgetFixture(t, env)
	if err := g.returnToThread(t.Context(), v, "child", emptyDelivery, nil); err == nil || !strings.Contains(err.Error(), "no current authorization") {
		t.Fatalf("attempted an unauthorized repair: %v", err)
	}
	v.consent = "superseded command"
	if err := g.verifyWave(t.Context(), v); err == nil || !strings.Contains(err.Error(), "consent expired") {
		t.Fatalf("empty delivery processed before authorization: %v", err)
	}
	v.consent = v.script.ContentSHA256
	if err := g.authorizeVerification(t.Context(), v); err != nil {
		t.Fatal(err)
	}
	if err := g.checkVerificationGrant(v); err != nil {
		t.Fatal(err)
	}
	editFixtureSession(t, g, env.mainID, func(s *clefpb.Session) {
		s.PermissionMode = clefpb.PermissionMode_PERMISSION_MODE_STRICT
	})
	if err := g.checkVerificationGrant(v); err == nil {
		t.Fatal("stricter permission mode did not invalidate prior consent")
	}
}

func TestVerificationRevokedTrustStopsFurtherEdits(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	v := verificationBudgetFixture(t, env)
	id := projectScriptTrustID(v.wave.ProjectID, v.script.Phase, v.script.Name)
	path := filepath.Join(v.repo, "solir.yaml")
	setTrust := func(trusted bool) {
		t.Helper()
		if _, err := g.trustLedger.SetTrust(id, auth.TrustKindWorkspaceSetup, path, v.script.ContentSHA256, trusted, nil); err != nil {
			t.Fatal(err)
		}
	}
	setTrust(true)
	if err := g.authorizeVerification(t.Context(), v); err != nil {
		t.Fatal(err)
	}
	if err := g.checkVerificationGrant(v); err != nil {
		t.Fatal(err)
	}
	setTrust(false)
	if err := g.checkVerificationGrant(v); err == nil {
		t.Fatal("revoked trust accepted")
	}
	setTrust(true)
	if err := os.WriteFile(path, []byte("scripts:\n  verify: changed\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := g.checkVerificationGrant(v); err == nil {
		t.Fatal("changed script accepted")
	}
}

func TestVerificationEmptyAndOrdinaryRepairShareOneAllowance(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	v := verificationBudgetFixture(t, env)
	peer := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	trusted, err := g.verifyOrApproveProjectScriptTrust(peer, v.wave.ProjectID, filepath.Join(v.repo, "solir.yaml"), v.script, true)
	if err != nil || !trusted {
		t.Fatalf("trust verification fixture: %v", err)
	}
	ids := suggestTestThreads(t, env, "proposal", map[string]any{"prompt": "Update the README", "use_worktree": true})
	var writes, reviews []string
	var childID string
	g.toolExecHook = func(_ context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId == env.mainID {
			reviews = append(reviews, req.Prompt)
			return parsedCLIOutput{Text: "REVISE " + childID}, nil
		}
		childID = req.SessionId
		writes = append(writes, g.runSnapshot(childID).GetRunId())
		if len(writes) == 1 {
			return parsedCLIOutput{Text: "No changes"}, nil
		}
		dir := g.sessionSnapshot(childID).GetWorktreePath()
		if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte(req.Prompt+"\n"), 0644); err != nil {
			return parsedCLIOutput{}, err
		}
		return parsedCLIOutput{Text: "Repaired"}, nil
	}
	if _, err := submitProjectRequest(t, env, startTestThreads(env, ids...), "start-edits"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if len(writes) != 3 || len(reviews) != 2 {
		t.Fatalf("expected original edit, empty retry and one repair, got %v and %d reviews", writes, len(reviews))
	}
	for i, id := range writes[1:] {
		if id == writes[i] || !strings.HasPrefix(id, "run-repair-") || !strings.Contains(reviews[i], id) {
			t.Fatalf("review %d lost repair identity %q", i, id)
		}
	}
	if !completedRun(g.runSnapshot(childID), writes[2]) || g.sessionSnapshot(env.mainID).GetVerifiedChange() != nil {
		t.Fatal("failed review was published as verified or latest repair lost")
	}
}
