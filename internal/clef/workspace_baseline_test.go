package clef

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestWorkspaceBaselineFirstWriteAndResume(t *testing.T) {
	gw, home := newWave2BGateway(t, nil)
	repo := filepath.Join(home, "repo")
	initClefTestGitRepo(t, repo)
	subdir := filepath.Join(repo, "sub")
	if err := os.Mkdir(subdir, 0700); err != nil {
		t.Fatal(err)
	}
	register := func(dir string, preview bool) *clefpb.Project {
		t.Helper()
		msg, err := invokePeerOp(t, gw, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Dir: dir, InspectOnly: preview})
		if err != nil {
			t.Fatal(err)
		}
		return msg.(*clefpb.Project)
	}
	preview := register(subdir, true)
	canonical, err := filepath.EvalSymlinks(repo)
	if err != nil || preview.GetDir() != canonical || preview.GetId() != "" || len(gw.listProjectsPB()) != 0 {
		t.Fatalf("unexpected preview %+v: %v", preview, err)
	}
	project := register(subdir, false)
	pid := project.GetId()
	if pid == "" || register(repo, false).GetId() != pid || len(gw.listProjectsPB()) != 1 {
		t.Fatal("project duplicated")
	}
	sess, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: pid})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{sess.GetId(), project.GetMainSessionId(), ""} {
		if _, err := gw.resolveWritableSessionDir(pid, id); err == nil {
			t.Fatalf("allowed direct write via %s", id)
		}
	}
	checkFirstWrite(t, gw, sess)
}

func checkFirstWrite(t *testing.T, gw *Gateway, sess *clefpb.Session) {
	t.Helper()
	pid := sess.GetProjectId()
	req := &clefpb.SendPromptRequest{SessionId: sess.GetId(), WorkspaceMode: "write", BaselineMode: "current"}
	if _, err := gw.preparePromptWorkspace(t.Context(), sess, req); err == nil {
		t.Fatal("allowed write without baseline")
	}
	msg, err := invokePeerOp(t, gw, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_GIT_STATUS, &clefpb.GitStatusRequest{ProjectId: pid, InspectBaseline: true})
	if err != nil {
		t.Fatal(err)
	}
	req.BaselineRevision = msg.(*clefpb.GitStatusResponse).GetBaselineRevision()
	checkUnavailableWorkspace(t, gw, sess, req)
	prepared, err := gw.preparePromptWorkspace(t.Context(), sess, req)
	if err != nil {
		t.Fatal(err)
	}
	root, err := gw.resolveWritableSessionDir(pid, sess.GetId())
	if err != nil || root == gw.ProjectDir(pid) || root != prepared.GetWorktreePath() || prepared.GetOriginHead() == "" || prepared.GetBaseCommit() == "" {
		t.Fatalf("unbound isolated thread %+v: %v", prepared, err)
	}
	resumed, err := gw.preparePromptWorkspace(t.Context(), sess, &clefpb.SendPromptRequest{WorkspaceMode: "write"})
	if err != nil || resumed.GetWorktreePath() != root {
		t.Fatalf("resume: %v", err)
	}
	other, err := gw.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: pid})
	if err != nil {
		t.Fatal(err)
	}
	req.SessionId = other.GetId()
	independent, err := gw.preparePromptWorkspace(t.Context(), other, req)
	if err != nil || independent.GetWorktreePath() == root {
		t.Fatalf("second workspace: %v", err)
	}
	if err := os.Rename(root, root+"-moved"); err != nil {
		t.Fatal(err)
	}
	req.SessionId = sess.GetId()
	if _, err := gw.preparePromptWorkspace(t.Context(), sess, req); err == nil {
		t.Fatal("fell back to main after disappearance")
	}
	if err := os.Rename(independent.GetWorktreePath(), root); err != nil {
		t.Fatal(err)
	}
	if _, err := gw.resolveWritableSessionDir(pid, sess.GetId()); err == nil {
		t.Fatal("adopted other thread at moved path")
	}
}

func checkUnavailableWorkspace(t *testing.T, gw *Gateway, sess *clefpb.Session, req *clefpb.SendPromptRequest) {
	t.Helper()
	path, err := gw.threadWorkspacePath(sess)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := gw.preparePromptWorkspace(t.Context(), sess, req); err == nil || classifyHandlerError(clefpb.ClefOp_CLEF_OP_SESSION_SEND, err).GetI18NKey() != "err.worktree_create" {
		t.Fatalf("occupied workspace: %v", err)
	}
	if gw.sessionSnapshot(sess.GetId()).GetWorktreePath() != "" {
		t.Fatal("occupied workspace bound")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
}

func TestMissingSkillDoesNotStartWork(t *testing.T) {
	g, _ := newWave2BGateway(t, nil)
	sess, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "claude"})
	if err != nil {
		t.Fatal(err)
	}
	req := &clefpb.SendPromptRequest{SessionId: sess.GetId(), ToolId: "claude", Prompt: "review", MountedSkills: []string{"absent-skill"}, WorkspaceMode: "read"}
	_, err = g.sendSessionPrompt(t.Context(), nil, req, "missing-skill")
	if err == nil || classifyHandlerError(clefpb.ClefOp_CLEF_OP_SESSION_SEND, err).GetI18NKey() != "err.skill_unavailable" {
		t.Fatalf("missing skill: %v", err)
	}
	if g.sessionSnapshot(sess.GetId()).GetEventCount() != 0 || g.turnInProgress(sess.GetId()) {
		t.Fatal("work started despite missing skill")
	}
	if err := g.checkMountedSkills([]string{a2ui.SkillName}); err != nil {
		t.Fatal(err)
	}
}
