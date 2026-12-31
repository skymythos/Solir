package clef

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func TestWorkspaceReceipt(t *testing.T) {
	f := newReviewFixture(t)
	project := requireProjectSnapshot(t, f.gateway, f.thread.ProjectId)
	root := createWorkspaceForTest(t, f, "create-root", &clefpb.CreateSessionRequest{ProjectId: project.Id, ToolId: "codex", UseWorktree: true, WorkspaceBranch: "docs/review"})
	linked := createWorkspaceForTest(t, f, "link-root", &clefpb.CreateSessionRequest{ProjectId: project.Id, ToolId: "codex", WorkspaceId: root.Id})
	direct := createWorkspaceForTest(t, f, "link-main", &clefpb.CreateSessionRequest{ProjectId: project.Id, ToolId: "codex", WorkspaceId: project.MainSessionId})
	for _, tc := range []struct{ sid, dir string }{
		{project.MainSessionId, f.repo},
		{direct.Id, f.repo},
		{linked.Id, root.WorktreePath},
		{root.Id, root.WorktreePath},
	} {
		t.Run(tc.sid, func(t *testing.T) {
			checkWorkspaceReceipt(t, f, tc.sid, tc.dir)
		})
	}
}

func checkWorkspaceReceipt(t *testing.T, f reviewFixture, sid, dir string) {
	t.Helper()
	file := filepath.Join(dir, "README.md")
	if err := os.WriteFile(file, []byte("uncommitted\n"), 0600); err != nil {
		t.Fatal(err)
	}
	f.gateway.toolExecHook = func(_ context.Context, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "updated"}, os.WriteFile(file, []byte("changed\n"), 0600)
	}
	var sent clefpb.SendPromptResponse
	callGatewayTestRPC(t, f.client, "send-"+sid, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{SessionId: sid, ToolId: "codex", WorkspaceMode: workspaceMode, Prompt: "Update guide"}, &sent)
	f.gateway.asyncWG.Wait()
	if run := requireRunSnapshot(t, f.gateway, sid); run.Status != "done" {
		t.Fatalf("run incomplete: %v", run)
	}
	checkWorkspaceVerificationSource(t, f, sid, sent.RunId)
	if err := os.WriteFile(file, []byte("live\n"), 0600); err != nil {
		t.Fatal(err)
	}
	req := &clefpb.ProjectDiffRequest{ProjectId: f.thread.ProjectId, SessionId: sid, Source: "turn", TurnId: sent.RunId}
	var out clefpb.ProjectDiffResponse
	callGatewayTestRPC(t, f.client, "receipt-"+sid, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req, &out)
	if out.TurnId != sent.RunId || out.ReviewStatus != nil || out.ReviewRevision != "" || len(out.Files) != 1 {
		t.Fatalf("unexpected turn review: %v", &out)
	}
	change := out.Files[0]
	if change.Path != "README.md" || change.Added != 1 || change.Deleted != 1 || !strings.Contains(change.Patch, "-uncommitted") || !strings.Contains(change.Patch, "+changed") {
		t.Fatalf("wrong checkpoint: %v", change)
	}
	if staged, err := projects.RunGit(t.Context(), dir, "diff", "--cached", "--name-only"); err != nil || staged != "" {
		t.Fatalf("unexpected index: %q %v", staged, err)
	}
	req.SessionId = f.thread.Id
	if callPipeRPC(t, f.client, "mismatch-"+sid, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req).Ok {
		t.Fatal("exposed a different session's snapshot")
	}
}

func checkWorkspaceVerificationSource(t *testing.T, f reviewFixture, sid, run string) {
	t.Helper()
	root := requireSessionSnapshot(t, f.gateway, sid)
	if root.WorkspaceId != "" && root.WorkspaceId != sid {
		root = requireSessionSnapshot(t, f.gateway, root.WorkspaceId)
	}
	if root.WorktreePath == "" {
		return
	}
	project := requireProjectSnapshot(t, f.gateway, root.ProjectId)
	v := &verificationRun{parent: requireSessionSnapshot(t, f.gateway, project.MainSessionId), repo: f.repo, wave: orchestration.Wake{ProjectID: project.Id, ParentSessionID: project.MainSessionId}}
	if err := f.gateway.selectVerificationSource(t.Context(), v, root.Branch); err != nil || v.sourceThread != root.Id {
		t.Fatalf("branch not selected: %q %v", v.sourceThread, err)
	}
	bundle, err := f.gateway.manualThreadReview(t.Context(), v)
	if checkErr := f.gateway.checkEditRun(orchestration.Summary{ThreadID: root.Id, RunID: run}); checkErr != nil {
		t.Fatal(checkErr)
	}
	if err != nil || len(bundle.sources) != 1 || bundle.sources[0].RunId != run || !strings.Contains(bundle.evidence, "+changed") {
		t.Fatalf("missing worktree changes: %v %v", bundle.sources, err)
	}
}
