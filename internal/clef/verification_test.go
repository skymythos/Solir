package clef

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func TestVerificationRequiresExplicitReview(t *testing.T) {
	owners := map[string]string{"a.go": "a", "b.go": "b"}
	for _, out := range []string{"", "not APPROVE", "REVISE ghost", "APPROVE\nBLOCK", "APPROVE NOW", "REVISE a b"} {
		if _, err := reviewDecision(out, owners, true); err == nil {
			t.Fatalf("accepted %q", out)
		}
	}
	if _, err := reviewDecision("APPROVE", owners, false); err == nil {
		t.Fatal("failed tests cannot be approved")
	}
	if id, err := reviewDecision("Needs a fix\nREVISE b", owners, false); err != nil || id != "b" {
		t.Fatal("lost original owner")
	}
	if id, err := reviewDecision("Looks good\nAPPROVE", owners, true); err != nil || id != "" {
		t.Fatal("valid review rejected")
	}
	if failureOwner(owners, "b.go:4") != "b" || failureOwner(owners, "a.go b.go") != "" || failureOwner(owners, "data.go") != "" {
		t.Fatal("ambiguous test ownership")
	}
}

func TestOnlyLocalCoordinatorCanMergeTestedCommitOnce(t *testing.T) {
	env := newWaveTestEnv(t)
	ctx := t.Context()
	g := env.gw
	child, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{ProjectId: env.project.GetId(), ParentSessionId: env.mainID, UseWorktree: true, ToolId: "codex", Title: "Edit"})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(child.GetWorktreePath(), "README.md"), []byte("new\n"), 0644); err != nil {
		t.Fatal(err)
	}
	v := &verificationRun{
		parent: g.sessionSnapshot(env.mainID), repo: env.project.GetDir(),
		branch: projects.VerificationBranch{Name: "feature/solir-verify-proof"},
		wave:   persistedPendingWakeup{ProjectID: env.project.GetId(), Summaries: []threadCompletionSummary{{ThreadID: child.GetId(), Status: "done"}}},
	}
	v.gate = true
	config := filepath.Join(v.repo, "solir.yaml")
	if err = os.WriteFile(config, []byte("quality_gate: required\nscripts:\n  verify: go test ./...\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := hooks.LoadProjectConfig(v.repo)
	if err != nil {
		t.Fatal(err)
	}
	v.script = cfg.NamedScripts[0]
	b, err := g.collectReview(ctx, v)
	if err != nil {
		t.Fatal(err)
	}
	if err = v.branch.Assemble(ctx, v.repo, t.TempDir(), b.patches); err != nil {
		t.Fatal(err)
	}
	baseline, err := projects.InspectBaseline(ctx, v.repo)
	if err != nil {
		t.Fatal(err)
	}
	v.workspaceRevision = baseline.Revision
	if err = g.offerVerifiedMerge(ctx, v, b); err != nil {
		t.Fatal(err)
	}
	op := clefpb.ClefOp_CLEF_OP_SESSION_MERGE
	if opTrustTiers[op] != TrustLocalHostOnly {
		t.Fatal("merge exposed to remote peer")
	}
	req := &clefpb.MergeSessionRequest{SessionId: env.mainID, VerifiedCommit: v.branch.Head}
	if r := callPipeRPC(t, env.clientPipe, "stale", op, req); r.GetOk() {
		t.Fatal("wrong commit accepted")
	}
	if projects.ResolveGitHead(ctx, v.repo) != v.branch.Head {
		t.Fatal("merged before confirmation")
	}
	req.VerifiedCommit = v.branch.Commit
	if err = os.WriteFile(config, []byte("scripts:\n  verify: changed\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if r := callPipeRPC(t, env.clientPipe, "changed-script", op, req); r.GetOk() {
		t.Fatal("accepted stale verification command")
	}
	if err = os.WriteFile(config, []byte("quality_gate: required\nscripts:\n  verify: go test ./...\n"), 0600); err != nil {
		t.Fatal(err)
	}
	unrelated := filepath.Join(v.repo, "local.go")
	if err := os.WriteFile(unrelated, []byte("package local"), 0600); err != nil {
		t.Fatal(err)
	}
	if r := callPipeRPC(t, env.clientPipe, "changed-source", op, req); r.GetOk() {
		t.Fatal("accepted stale project snapshot")
	}
	if err := os.Remove(unrelated); err != nil {
		t.Fatal(err)
	}
	var result clefpb.MergeSessionResponse
	callGatewayTestRPC(t, env.clientPipe, "confirm", op, req, &result)
	if !result.GetMerged() || projects.ResolveGitHead(ctx, v.repo) != v.branch.Commit || g.sessionSnapshot(env.mainID).GetVerifiedChange() != nil {
		t.Fatal("confirmation did not consume candidate")
	}
	if r := callPipeRPC(t, env.clientPipe, "replay", op, req); r.GetOk() {
		t.Fatal("replayed confirmation")
	}
}

func TestVerificationDiscardsTestSandbox(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires a POSIX shell")
	}
	env := newWaveTestEnv(t)
	g, _ := newWave2BGateway(t, sandbox.NewDefaultDriver())
	ctx := t.Context()
	repo := env.project.GetDir()
	v := &verificationRun{
		parent: env.gw.sessionSnapshot(env.mainID), repo: repo,
		wave:   persistedPendingWakeup{WaveID: "run-cleanup", ProjectID: env.project.GetId(), Summaries: []threadCompletionSummary{{ThreadID: "worker"}}},
		branch: projects.VerificationBranch{Name: "feature/solir-verify-cleanup", Target: "main", Head: projects.ResolveGitHead(ctx, repo)},
	}
	if err := os.WriteFile(filepath.Join(repo, "README.md"), []byte("candidate\n"), 0644); err != nil {
		t.Fatal(err)
	}
	patch, err := projects.SnapshotThread(ctx, repo, v.branch.Head)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(repo, "README.md"), []byte("unrelated\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(repo, "solir.yaml"), []byte("scripts:\n  verify: 'pwd && grep -qx candidate README.md'\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadProjectConfigForRun(repo)
	if err != nil {
		t.Fatal(err)
	}
	v.script = cfg.NamedScripts[0]
	result, err := g.runVerificationScript(ctx, v, []projects.ThreadPatch{patch})
	if err != nil || result.GetExitCode() != 0 {
		t.Fatalf("test command: %v, %v", result, err)
	}
	dir := strings.TrimSpace(result.GetStdout())
	if filepath.Base(dir) != "checkout" {
		t.Fatalf("expected isolated checkout, got %q", dir)
	}
	if _, err = os.Stat(filepath.Dir(dir)); !os.IsNotExist(err) {
		t.Fatalf("test sandbox retained: %v", err)
	}
}

func TestVerificationSeparatesTestReportsFromImplementationOwnership(t *testing.T) {
	owners := map[string]string{"src/search.ts": "impl", "scripts/search.test.mjs": "tests", "internal/search_test.go": "tests", "tests/search.ts": "tests"}
	for _, path := range []string{"scripts/search.test.mjs", "internal/search_test.go", "tests/search.ts"} {
		if id := failureOwner(owners, path+":24 assertion failed"); id != "" {
			t.Fatalf("sent test failure to %s without diagnosis", id)
		}
		if id := failureOwner(owners, path+" failed at src/search.ts:5"); id != "impl" {
			t.Fatalf("implementation not identified: %q", id)
		}
	}
}

func TestVerificationNewDispatchRetiresOldCandidate(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.updateVerifiedChange(env.mainID, &clefpb.VerifiedChange{Commit: "previous"})
	req := &clefpb.SendPromptRequest{SessionId: env.mainID, WorkspaceMode: "read"}
	g.applyTurnScope(req)
	if g.sessionSnapshot(env.mainID).GetVerifiedChange() == nil {
		t.Fatal("ordinary discussion lost the candidate")
	}
	req.WorkspaceMode = "coordinate"
	g.applyTurnScope(req)
	if g.sessionSnapshot(env.mainID).GetVerifiedChange() != nil {
		t.Fatal("new assignment still exposes old confirmation")
	}
}

func TestVerificationApprovalDistinguishesActionsFromDescriptions(t *testing.T) {
	g := &Gateway{}
	if g.needsTurnApproval("Run tests on the merged snapshot") || g.needsTurnApproval("Solir will run all tests after merging.") {
		t.Fatal("review description requested merge approval")
	}
	for _, request := range []string{"git merge topic", "MERGE this branch", "after merging into main", "git merge branch after merging.", "merging into main", "push the merged snapshot", "delete files"} {
		if !g.needsTurnApproval(request) {
			t.Fatalf("missed action %q", request)
		}
	}
	g.permissionMode = clefpb.PermissionMode_PERMISSION_MODE_STRICT
	if !g.needsTurnApproval("Review the merged snapshot") {
		t.Fatal("strict mode bypassed")
	}
}

func TestVerificationEmptyDeliveryScope(t *testing.T) {
	empty := threadCompletionSummary{ThreadID: "t", Status: "blocked", Error: emptyDelivery}
	v := verificationRun{wave: persistedPendingWakeup{Summaries: []threadCompletionSummary{empty}}}
	if v.emptyThread() != "t" {
		t.Fatal("missed empty delivery")
	}
	for _, invalid := range []threadCompletionSummary{{Status: "blocked", Error: "permission denied"}, {Status: "failed"}, {Status: "waiting_approval"}} {
		v.wave.Summaries = []threadCompletionSummary{empty, invalid}
		if v.emptyThread() != "" {
			t.Fatal("retried a blocked batch")
		}
	}
}

func TestDelegatedCoordinatorOnlyDuringActiveLocalRun(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.turnModes.Store(env.mainID, "coordinate")
	end := g.beginSessionRun(env.mainID, "run-test")
	conn := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	b := newStructuredStreamBridge(g, t.Context(), conn, env.mainID, env.project.GetId(), "run-test", "agy", "", "block")
	p := adapters.ApprovalPrompt{CoordinatorDispatch: true, Kind: "execute"}
	if !b.delegatedDispatch(p) {
		t.Fatal("expected authorized dispatch")
	}
	g.stateMu.Lock()
	old := g.permissionMode
	g.permissionMode = clefpb.PermissionMode_PERMISSION_MODE_STRICT
	g.stateMu.Unlock()
	if b.delegatedDispatch(p) {
		t.Fatal("strict mode dispatch")
	}
	g.stateMu.Lock()
	g.permissionMode = old
	g.stateMu.Unlock()
	conn.peer.Transport = "paired_p2p"
	if b.delegatedDispatch(p) {
		t.Fatal("remote dispatch")
	}
	conn.peer.Transport = "unix-socket"
	end()
	if b.delegatedDispatch(p) {
		t.Fatal("stale dispatch")
	}
}

func TestVerificationConsentBindsLocalCommand(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	repo := env.project.GetDir()
	path := filepath.Join(repo, "solir.yaml")
	if err := os.WriteFile(path, []byte("scripts:\n  verify: check\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := hooks.LoadProjectConfig(repo)
	if err != nil {
		t.Fatal(err)
	}
	req := &clefpb.SendPromptRequest{WorkspaceMode: "coordinate", VerifyScriptSha256: cfg.NamedScripts[0].ContentSHA256}
	parent := g.sessionSnapshot(env.mainID)
	local := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	if err = g.checkBatchConsent(local, parent, req); err != nil {
		t.Fatal(err)
	}
	if g.checkBatchConsent(nil, parent, req) == nil {
		t.Fatal("nonlocal consent")
	}
	if err = os.WriteFile(path, []byte("scripts:\n  verify: changed\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if g.checkBatchConsent(local, parent, req) == nil {
		t.Fatal("stale consent")
	}
}

func TestVerificationRequiredGateCannotDowngrade(t *testing.T) {
	repo := t.TempDir()
	path := filepath.Join(repo, "solir.yaml")
	script := "scripts:\n  verify: check\n"
	if err := os.WriteFile(path, []byte("quality_gate: required\n"+script), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := hooks.LoadProjectConfig(repo)
	if err != nil || !cfg.RequireQualityGate {
		t.Fatalf("missing gate: %v", err)
	}
	v := verificationRun{gate: true, script: cfg.NamedScripts[0]}
	if err = checkVerificationCommand(repo, v.checkLabel()); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	if checkVerificationCommand(repo, v.checkLabel()) == nil {
		t.Fatal("downgrade accepted")
	}
	plain, err := hooks.LoadProjectConfig(repo)
	if err != nil || plain.NamedScripts[0].ContentSHA256 == v.script.ContentSHA256 {
		t.Fatal("gate change kept consent")
	}
}

func TestVerificationWorkerTools(t *testing.T) {
	req := &clefpb.SendPromptRequest{ToolId: "claude", WorkspaceMode: "write"}
	ctx := context.WithValue(t.Context(), batchEditKey{}, true)
	if !slices.Equal(scopeClaudeTools(ctx, req, nil), []string{"--tools", "Read,Glob,Grep,Edit,Write"}) {
		t.Fatal("unbounded edit worker")
	}
	if len(scopeClaudeTools(t.Context(), req, nil)) > 0 {
		t.Fatal("ordinary thread restricted")
	}
	req.ToolId = "codex"
	if len(scopeClaudeTools(ctx, req, nil)) > 0 {
		t.Fatal("Claude flags passed to Codex")
	}
}

func TestVerificationQualityGateRequiresExactCommit(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("local Unix socket")
	}
	env := newWaveTestEnv(t)
	repo := env.project.GetDir()
	ctx := t.Context()
	v := verificationRun{repo: repo, gate: true, branch: projects.VerificationBranch{Name: "feature/solir-verify-108", Head: projects.ResolveGitHead(ctx, repo), Target: "main"}}
	patch := projects.ThreadPatch{Paths: []string{"proof.txt"}, Diff: "diff --git a/proof.txt b/proof.txt\nnew file mode 100644\n--- /dev/null\n+++ b/proof.txt\n@@ -0,0 +1 @@\n+proof\n"}
	if err := v.branch.Assemble(ctx, repo, t.TempDir(), []projects.ThreadPatch{patch}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SOLIR_QUALITY_SOCKET", "")
	if _, err := env.gw.runQualityGate(ctx, &v); err == nil {
		t.Fatal("missing gate accepted")
	}
	tmp, err := os.MkdirTemp("", "sq-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if e := os.RemoveAll(tmp); e != nil {
			t.Error(e)
		}
	}()
	path := filepath.Join(tmp, "ci")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if e := ln.Close(); e != nil {
			t.Error(e)
		}
	}()
	t.Setenv("SOLIR_QUALITY_SOCKET", path)
	for _, id := range []string{"stale", v.branch.Commit} {
		done := make(chan error, 1)
		go func() {
			conn, e := ln.Accept()
			if e != nil {
				done <- e
				return
			}
			var req map[string]string
			if e = json.NewDecoder(conn).Decode(&req); e == nil && req["commit"] == v.branch.Commit {
				e = json.NewEncoder(conn).Encode(qualityResult{Commit: id, Status: "pass"})
			}
			if closeErr := conn.Close(); e == nil {
				e = closeErr
			}
			done <- e
		}()
		_, err = env.gw.runQualityGate(ctx, &v)
		if e := <-done; e != nil {
			t.Fatal(e)
		}
		if (err == nil) != (id == v.branch.Commit) {
			t.Fatalf("commit %s: %v", id, err)
		}
	}
}

func TestManualReviewLeavesVerificationRunActive(t *testing.T) {
	g, sid := relayThread(t)
	g.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "APPROVE"}, nil
	}
	req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", Prompt: "/verify", WorkspaceMode: "read"}
	ctx, err := g.reserveRun(t.Context(), "run-verify", req)
	if err != nil {
		t.Fatal(err)
	}
	v := &verificationRun{parent: g.sessionSnapshot(sid), wave: persistedPendingWakeup{WaveID: "run-verify"}}
	if _, _, err = g.reviewBundle(ctx, v, reviewBundle{}, ""); err != nil {
		t.Fatal(err)
	}
	if ctx.Err() != nil || g.runSnapshot(sid).GetStatus() != "running" {
		t.Fatal("review completed its parent before the checks ran")
	}
	if err = g.finishLocalRun(req, "run-verify", errBranchTests, nil, 0); !errors.Is(err, errBranchTests) || g.runSnapshot(sid).GetStatus() != "failed" {
		t.Fatal("post-review failure lost")
	}
}

func TestManualThreadVerification(t *testing.T) {
	env := newWaveTestEnv(t)
	g, ctx := env.gw, t.Context()
	pid, repo := env.project.GetId(), env.project.GetDir()
	s, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{ProjectId: pid})
	if err != nil {
		t.Fatal(err)
	}
	base, err := projects.InspectBaseline(ctx, repo)
	if err != nil {
		t.Fatal(err)
	}
	s, err = g.preparePromptWorkspace(ctx, s, &clefpb.SendPromptRequest{WorkspaceMode: "write", BaselineMode: "head", BaselineRevision: base.Revision})
	if err != nil {
		t.Fatal(err)
	}
	v := &verificationRun{parent: g.sessionSnapshot(env.mainID), repo: repo, wave: persistedPendingWakeup{ProjectID: pid}}
	other := &verificationRun{repo: repo, wave: persistedPendingWakeup{ProjectID: "other"}}
	if g.selectVerificationSource(ctx, other, s.GetBranch()) == nil || g.selectVerificationSource(ctx, v, "") == nil {
		t.Fatal("manual checkout selected implicitly or across projects")
	}
	if err = g.selectVerificationSource(ctx, v, s.GetBranch()); err != nil || v.sourceThread != s.GetId() {
		t.Fatalf("wrong thread: %v", err)
	}
	file := filepath.Join(s.GetWorktreePath(), "README.md")
	if err = os.WriteFile(file, []byte("review me\n"), 0644); err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"running", "unknown", "waiting_approval", "failed", "stopped"} {
		g.setSessionRunStatus(s.GetId(), status)
		if _, err = g.collectReview(ctx, v); err == nil {
			t.Fatalf("review accepted %s thread", status)
		}
	}
	g.setSessionRunStatus(s.GetId(), "done")
	if _, err := g.collectReview(ctx, v); err == nil {
		t.Fatal("accepted a workspace with no completed run")
	}
	req := &clefpb.SendPromptRequest{SessionId: s.GetId(), ToolId: "codex"}
	if _, err := g.reserveRun(ctx, "manual", req); err != nil {
		t.Fatal(err)
	}
	if err := g.markDispatch(s.GetId(), "manual"); err != nil {
		t.Fatal(err)
	}
	if err := g.finishLocalRun(req, "manual", nil, nil, 0); err != nil {
		t.Fatal(err)
	}
	b, err := g.collectReview(ctx, v)
	if err != nil || !strings.Contains(b.evidence, "review me") || len(b.owners) != 0 {
		t.Fatalf("unexpected manual review: %v", err)
	}
	if err = v.checkout(ctx, t.TempDir(), b.patches); err != nil {
		t.Fatal(err)
	}
	if err = v.branch.CheckRevision(ctx, repo); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, []byte("late change\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err = g.offerVerifiedMerge(ctx, v, b); err == nil || !strings.Contains(err.Error(), "edits changed") {
		t.Fatalf("expected stale review: %v", err)
	}
}
