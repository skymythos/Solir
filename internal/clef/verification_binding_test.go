package clef

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func recordVerificationRun(t *testing.T, g *Gateway, sid, id, mode, prompt string) {
	t.Helper()
	s := requireSessionSnapshot(t, g, sid)
	req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: s.ToolId, WorkspaceMode: mode, Prompt: prompt}
	_, _, err := g.recordUserEvent(sessionlog.AppendInput{
		SessionID: sid, ProjectID: s.ProjectId, CLI: s.ToolId, Type: sessionlog.EventChatPrompt,
		BlockID: "blk-u-" + id, BlockKind: sessionlog.BlockText, Run: g.acceptedFact(id, req),
		Payload: map[string]string{"role": "user", "content": prompt},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.reserveRun(t.Context(), id, req); err != nil {
		t.Fatal(err)
	}
	if err := g.markDispatch(sid, id); err != nil {
		t.Fatal(err)
	}
	if err := g.finishLocalRun(req, id, nil, nil, 0); err != nil {
		t.Fatal(err)
	}
}

func TestVerificationRequiresBoundCompletedRun(t *testing.T) {
	for _, test := range []struct {
		name, source, latest, status string
		ok                           bool
	}{
		{"original", "edit", "edit", sessionlog.RunDone, true},
		{"missing", "", "edit", sessionlog.RunDone, false},
		{"legacy", "", "", sessionlog.RunDone, false},
		{"repaired", "repair", "repair", sessionlog.RunDone, true},
		{"superseded", "repair", "later", sessionlog.RunDone, false},
		{"unknown", "repair", "repair", runUnknown, false},
		{"running", "repair", "repair", sessionlog.RunRunning, false},
		{"failed", "repair", "repair", sessionlog.RunFailed, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			g := &Gateway{sessionActivity: map[string]sessionActivity{"work": {runID: test.latest, status: test.status}}}
			err := g.checkEditRun(orchestration.Summary{ThreadID: "work", RunID: test.source, Status: sessionlog.RunDone})
			if (err == nil) != test.ok {
				t.Fatalf("edit source %q with %q in %s: %v", test.source, test.latest, test.status, err)
			}
		})
	}
}

func TestVerificationBindsRequestAndExactRetry(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	recordVerificationRun(t, g, env.mainID, "run-origin", "coordinate", "Original assignment")
	recordVerificationRun(t, g, env.mainID, "run-chat", "read", "A later discussion")
	parent := requireSessionSnapshot(t, g, env.mainID)
	if err := g.checkVerificationOrigin(parent, "run-origin", false); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", "missing", "run-chat"} {
		if err := g.checkVerificationOrigin(parent, id, false); err == nil {
			t.Fatalf("accepted invalid assignment %q", id)
		}
	}
	if err := g.checkVerificationOrigin(parent, "run-origin", true); err == nil {
		t.Fatal("automatic verification reclassified as a manual branch")
	}
	prompt, err := g.emptyRetryPrompt(parent, "run-origin")
	if err != nil || !strings.Contains(prompt, "Original assignment") || strings.Contains(prompt, "later discussion") {
		t.Fatalf("retried the wrong assignment: %q, %v", prompt, err)
	}
	if _, err = g.emptyRetryPrompt(parent, "missing"); err == nil {
		t.Fatal("missing original assignment fell back to the latest message")
	}
	appendReviewedTurn(t, env, "handoff", "claude")
	if err = g.checkVerificationOrigin(parent, "run-origin", false); err == nil {
		t.Fatal("handoff reopened the old verification")
	}
}

func TestVerificationAdmissionReleasesOnlyOwnedSources(t *testing.T) {
	g := &Gateway{}
	source := verificationSource(&clefpb.Session{Id: "one", BaselineRevision: "base"}, "run-one", projects.ThreadPatch{Diff: "changed", ReviewRevision: "v1"})
	other := proto.CloneOf(source)
	other.ThreadId = "two"
	g.admissions.Store(other.ThreadId, "another owner")
	for _, invalid := range []*clefpb.VerificationSource{other, source, nil, {ThreadId: "missing"}} {
		if _, err := g.holdVerificationSources([]*clefpb.VerificationSource{source, invalid}); err == nil {
			t.Fatal("accepted missing, busy or duplicate source")
		}
		if _, held := g.admissions.Load(source.ThreadId); held {
			t.Fatal("held a source after rejection")
		}
		if owner, _ := g.admissions.Load(other.ThreadId); owner != "another owner" {
			t.Fatal("released another action")
		}
	}
}

func TestVerificationBindsSourceAndRejectsLegacySuccess(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	recordVerificationRun(t, g, env.mainID, "run-current", "coordinate", "Edit documentation")
	parent := requireSessionSnapshot(t, g, env.mainID)
	change := &clefpb.VerifiedChange{VerificationRunId: "run-current"}
	if err := g.checkVerificationSources(t.Context(), parent, change, projects.VerificationBranch{}, checkReviewSnapshot); err == nil {
		t.Fatal("missing source list accepted")
	}
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{
		ProjectId: parent.ProjectId, ParentSessionId: parent.Id, UseWorktree: true, ToolId: "codex", Title: "Edit",
	})
	if err != nil {
		t.Fatal(err)
	}
	recordVerificationRun(t, g, child.Id, "edit", "write", "Edit documentation")
	if err = checkReviewSnapshot(t.Context(), child, nil); err != nil {
		t.Fatalf("empty delivery unavailable: %v", err)
	}
	if err = os.WriteFile(filepath.Join(child.GetWorktreePath(), "README.md"), []byte("changed\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err = checkReviewSnapshot(t.Context(), child, nil); err == nil {
		t.Fatal("late change still treated as an empty delivery")
	}
	patch, err := projects.ReviewThread(t.Context(), child.GetWorktreePath(), child.GetBaseCommit())
	if err != nil {
		t.Fatal(err)
	}
	change.Sources = []*clefpb.VerificationSource{verificationSource(child, "edit", patch)}
	if err = checkReviewSnapshot(t.Context(), child, change.Sources[0]); err != nil {
		t.Fatal(err)
	}
	recordVerificationRun(t, g, child.Id, "later", "write", "Do something else")
	if err = g.checkVerificationSources(t.Context(), parent, change, projects.VerificationBranch{}, checkReviewSnapshot); err == nil || !strings.Contains(err.Error(), "replaced") {
		t.Fatalf("verified merge failed to recheck the run: %v", err)
	}
}

func TestManualVerificationOfExistingBranchHasAnOrigin(t *testing.T) {
	env := newWaveTestEnv(t)
	g, ctx := env.gw, t.Context()
	v := verificationBudgetFixture(t, env)
	v.wave.Summaries = nil
	v.branch = projects.VerificationBranch{Name: "feature/solir-verify-manual", Head: projects.ResolveGitHead(ctx, v.repo), Target: "main"}
	patch := projects.ThreadPatch{Paths: []string{"proof.txt"}, Diff: "diff --git a/proof.txt b/proof.txt\nnew file mode 100644\n--- /dev/null\n+++ b/proof.txt\n@@ -0,0 +1 @@\n+proof\n"}
	if err := v.branch.Assemble(ctx, v.repo, t.TempDir(), []projects.ThreadPatch{patch}); err != nil {
		t.Fatal(err)
	}
	recordVerificationRun(t, g, env.mainID, v.wave.WaveID, "read", "/verify "+v.branch.Name)
	v.parent = requireSessionSnapshot(t, g, env.mainID)
	v.consent = v.script.ContentSHA256
	b, err := g.firstReview(ctx, v)
	if err != nil {
		t.Fatal(err)
	}
	b.checkedCommit = v.branch.Commit
	if err = g.offerVerifiedMerge(ctx, v, b); err != nil {
		t.Fatal(err)
	}
	change := requireSessionSnapshot(t, g, env.mainID).GetVerifiedChange()
	if !change.GetManualBranch() || len(change.GetSources()) != 0 || change.GetVerificationRunId() != v.wave.WaveID {
		t.Fatalf("invalid manual source: %v", change)
	}
	req := &clefpb.MergeSessionRequest{SessionId: env.mainID, VerifiedCommit: v.branch.Commit, VerificationRunId: v.wave.WaveID}
	var result clefpb.MergeSessionResponse
	callGatewayTestRPC(t, env.clientPipe, "merge-branch", clefpb.ClefOp_CLEF_OP_SESSION_MERGE, req, &result)
	if !result.GetMerged() {
		t.Fatal("manual branch could not be merged")
	}
}

func TestVerificationRetiresEarlierRequestButKeepsDiscussion(t *testing.T) {
	env := newWaveTestEnv(t)
	g, parent := env.gw, env.mainID
	recordVerificationRun(t, g, parent, "original", "coordinate", "Edit documentation")
	recordVerificationRun(t, g, parent, "discuss", "read", "Explain the change")
	recordVerificationRun(t, g, parent, "suggestion", proposeMode, "/verify proposal")
	recordVerificationRun(t, g, parent, "discuss-command", "discuss", "/verify branch")
	for _, run := range []string{"suggestion", "discuss-command"} {
		if err := g.checkVerificationOrigin(requireSessionSnapshot(t, g, parent), run, true); err == nil {
			t.Fatal("non-executing prompt became a verification", run)
		}
	}
	if err := g.checkVerificationOrigin(requireSessionSnapshot(t, g, parent), "original", false); err != nil {
		t.Fatal(err)
	}
	recordVerificationRun(t, g, parent, "new-check", "read", "/verify topic")
	if err := g.checkVerificationOrigin(requireSessionSnapshot(t, g, parent), "original", false); err == nil {
		t.Fatal("late result replaced a newer manual review")
	}
	if err := g.checkVerificationOrigin(requireSessionSnapshot(t, g, parent), "new-check", true); err != nil {
		t.Fatal(err)
	}
	recordVerificationRun(t, g, parent, "new-batch", startThreadsMode, "Start reviewed work")
	if err := g.checkVerificationOrigin(requireSessionSnapshot(t, g, parent), "new-check", true); err == nil {
		t.Fatal("a new batch inherited a previous verification")
	}
}

func TestVerificationCandidateMustBeDurableBeforePublication(t *testing.T) {
	f := restartFixture(t)
	g := f.g
	change := &clefpb.VerifiedChange{Commit: "candidate", VerificationRunId: "origin"}
	restore := blockCoordinationSave(t, g)
	err := g.updateVerifiedChange(f.parent, change)
	restore()
	if err == nil || requireSessionSnapshot(t, g, f.parent).VerifiedChange != nil {
		t.Fatal("failed write exposed a candidate")
	}
	if err := g.updateVerifiedChange(f.parent, change); err != nil {
		t.Fatal(err)
	}
	change.Commit = "later"
	if got := requireSessionSnapshot(t, f.restart(t), f.parent).GetVerifiedChange().GetCommit(); got != "candidate" {
		t.Fatalf("saved a mutable source: %s", got)
	}
}

func TestVerificationFailedNewBranchRetiresCandidate(t *testing.T) {
	env := newWaveTestEnv(t)
	g, parent := env.gw, env.mainID
	v := verificationBudgetFixture(t, env)
	if err := g.updateVerifiedChange(parent, &clefpb.VerifiedChange{Commit: "previous", VerificationRunId: "previous", VerifyScriptSha256: v.script.ContentSHA256}); err != nil {
		t.Fatal(err)
	}
	in := &clefpb.SendPromptRequest{SessionId: parent, ToolId: "claude", WorkspaceMode: "read", Prompt: "/verify unavailable-branch"}
	response, err := submitProjectRequest(t, env, in, "new-check")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if got := requireSessionSnapshot(t, g, parent); got.GetVerifiedChange() != nil || g.executionReceipt(parent, response.RunId) != sessionlog.RunFailed {
		t.Fatalf("a failed request still offered the old merge: %v", got)
	}
	if err = g.updateVerifiedChange(parent, &clefpb.VerifiedChange{Commit: "later"}); err != nil {
		t.Fatal(err)
	}
	replay, err := submitProjectRequest(t, env, in, "new-check")
	if err != nil || replay.GetRunId() != response.RunId || requireSessionSnapshot(t, g, parent).GetVerifiedChange().GetCommit() != "later" {
		t.Fatalf("a duplicate receipt removed a newer candidate: %v %v", replay, err)
	}
}

func TestVerificationNoticeKeysDistinguishCheckAttempts(t *testing.T) {
	v := verificationRun{wave: orchestration.Wake{WaveID: "origin"}, branch: projects.VerificationBranch{Commit: "same"}}
	id := v.noticeKey("test")
	if id != v.noticeKey("test") || id == v.noticeKey("fail") {
		t.Fatal("notice key does not represent one result")
	}
	v.wave.RepairsUsed++
	if id == v.noticeKey("test") {
		t.Fatal("lost a second attempt")
	}
	v.wave = orchestration.Wake{WaveID: "another"}
	if id == v.noticeKey("test") {
		t.Fatal("lost a new verification for the same commit")
	}
}

func requireLiveVerification(t *testing.T, env *waveTestEnv, run, want string) {
	t.Helper()
	req := &clefpb.ProjectConfigGetRequest{ProjectId: env.project.Id, VerificationRunId: run}
	for _, transport := range []string{"unix-socket", "paired_p2p"} {
		result, err := invokePeerOp(t, env.gw, PeerContext{Transport: transport}, clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_GET, req)
		if err != nil {
			t.Fatal(err)
		}
		config, ok := result.(*clefpb.ProjectConfigResponse)
		expected := want
		if transport != "unix-socket" {
			expected = ""
		}
		if !ok || config.VerifiedCommit != expected || config.VerificationRunId != run {
			t.Fatalf("current proof for %s and %q, want %q, got %v", transport, run, expected, result)
		}
	}
}

func requireOriginalConfirmation(t *testing.T, env *waveTestEnv, req *clefpb.MergeSessionRequest) {
	t.Helper()
	for _, run := range []string{"", "earlier"} {
		stale := proto.CloneOf(req)
		stale.VerificationRunId = run
		if r := callPipeRPC(t, env.clientPipe, "prior-"+run, clefpb.ClefOp_CLEF_OP_SESSION_MERGE, stale); r.GetOk() {
			t.Fatal("old confirmation merged a new proof")
		}
	}
}
