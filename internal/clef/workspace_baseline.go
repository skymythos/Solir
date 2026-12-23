package clef

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func (g *Gateway) resolveWritableSessionDir(projectID, sessionID string) (string, error) {
	_, dir, err := g.resolveWorkspaceActionDir(projectID, sessionID)
	if err != nil {
		return "", err
	}
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || sess.GetArchived() || sess.GetWorktreeMode() != "worktree" || sess.GetWorktreePath() != dir || g.isProjectMainChatSession(sess) {
		return "", errors.New("a writable isolated thread is required")
	}
	if err := g.checkActiveProject(sess.GetProjectId()); err != nil {
		return "", err
	}
	return dir, nil
}

func (g *Gateway) validateWorkspaceLocation(sess *clefpb.Session) error {
	dir := sess.GetWorktreePath()
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("worktree unavailable for session %q", sess.GetId())
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil || (sess.GetBaselineRevision() != "" && resolved != dir) {
		return errors.New("isolated workspace path has changed")
	}
	root, err := filepath.EvalSymlinks(g.ProjectDir(sess.GetProjectId()))
	if err != nil || workspaceRootsOverlap(resolved, root) {
		return errors.New("workspace overlaps the project root")
	}
	if sess.GetBaselineRevision() == "" {
		return nil
	}
	return g.verifyThreadWorkspace(sess)
}

func workspaceRootsOverlap(a, b string) bool {
	return a == b || strings.HasPrefix(a, b+string(filepath.Separator)) || strings.HasPrefix(b, a+string(filepath.Separator))
}

func (g *Gateway) verifyThreadWorkspace(sess *clefpb.Session) error {
	dir := sess.GetWorktreePath()
	expected, err := g.threadWorkspacePath(sess)
	if err != nil {
		return err
	}
	if dir != expected {
		return errors.New("workspace belongs to another thread")
	}
	gitDir, err := os.Lstat(filepath.Join(dir, ".git"))
	if err != nil || !gitDir.IsDir() {
		return errors.New("isolated repository unavailable")
	}
	return projects.VerifyBaseline(dir, sess.GetBaselineRevision(), sess.GetBranch(), sess.GetBaseCommit())
}

func (g *Gateway) threadWorkspacePath(sess *clefpb.Session) (string, error) {
	mgr, err := g.worktreeManager()
	if err != nil {
		return "", err
	}
	return mgr.PrivateWorkspacePath(sess.GetProjectId(), sess.GetId())
}

func (g *Gateway) preparePromptWorkspace(ctx context.Context, sess *clefpb.Session, req *clefpb.SendPromptRequest) (*clefpb.Session, error) {
	if req.GetWorkspaceMode() != "write" || sess.GetId() == "" || sess.GetProjectId() == "" || g.isProjectMainChatSession(sess) {
		return nil, errors.New("editing requires a local project thread")
	}
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	current, err := g.activeSession(sess.GetId())
	if err != nil {
		return nil, err
	}
	if current.GetWorktreeMode() == "worktree" || current.GetWorktreePath() != "" {
		if _, err := g.resolveWritableSessionDir(current.GetProjectId(), current.GetId()); err != nil {
			return nil, err
		}
		return current, nil
	}
	return g.materializeWorkspace(ctx, current, req)
}

func (g *Gateway) materializeWorkspace(ctx context.Context, current *clefpb.Session, req *clefpb.SendPromptRequest) (*clefpb.Session, error) {
	if req.GetBaselineRevision() == "" {
		return nil, errors.New("review the workspace baseline before editing")
	}
	prepared := proto.CloneOf(current)
	if err := g.stageThreadWorkspace(ctx, prepared, req); err != nil {
		return nil, err
	}
	updated, err := g.bindThreadWorkspace(prepared)
	if err != nil {
		return nil, errors.Join(err, os.RemoveAll(prepared.GetWorktreePath()))
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, updated.GetId(), updated)
	return updated, nil
}

func (g *Gateway) canInspectLinkedBaseline(conn *peerConn, in *clefpb.GitStatusRequest) bool {
	if conn == nil || !localReviewPeer(conn.peer) || in.ProjectId == "" {
		return false
	}
	sess := g.sessionSnapshot(in.SessionId)
	return sess != nil && !sess.Archived && sess.ProjectId == in.ProjectId && sess.WorktreeMode == "linked" && g.localThread(sess)
}

func (g *Gateway) stageThreadWorkspace(ctx context.Context, current *clefpb.Session, req *clefpb.SendPromptRequest) error {
	var linked string
	if current.WorktreeMode == "linked" {
		linked = current.Id
	}
	_, repo, err := g.resolveWorkspaceActionDir(current.ProjectId, linked)
	if err != nil {
		return err
	}
	return g.stageWorkspaceFrom(ctx, current, req, repo)
}

func (g *Gateway) linkedWorkspace(sess *clefpb.Session) (string, error) {
	seen := map[string]bool{sess.Id: true}
	for id := sess.ParentSessionId; id != "" && !seen[id]; {
		seen[id] = true
		parent, err := g.activeSession(id)
		if err != nil || parent.ProjectId != sess.ProjectId || !g.localThread(parent) {
			break
		}
		if parent.WorktreeMode == "linked" {
			id = parent.ParentSessionId
			continue
		}
		if !hasReviewBaseline(parent) {
			break
		}
		return g.resolveWritableSessionDir(parent.ProjectId, id)
	}
	return "", errors.New("the original workspace is no longer available")
}

func (g *Gateway) stageWorkspaceFrom(ctx context.Context, current *clefpb.Session, req *clefpb.SendPromptRequest, repo string) error {
	b, err := projects.InspectBaseline(ctx, repo)
	if err != nil {
		return err
	}
	if req.GetBaselineRevision() != "" && b.Revision != req.GetBaselineRevision() {
		return errors.New("workspace changed; review the baseline again")
	}
	path, err := g.threadWorkspacePath(current)
	if err != nil {
		return err
	}
	if workspaceRootsOverlap(path, repo) {
		return errors.New("workspace overlaps the project root")
	}
	if err := os.Mkdir(path, 0700); err != nil {
		return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: "WORKTREE_CREATE", I18NKey: "err.worktree_create", Detail: fmt.Sprintf("prepare isolated workspace: %v", err)}
	}
	branch := "feature/solir-" + strings.TrimPrefix(current.GetId(), "sess-")
	base, err := b.Materialize(ctx, repo, path, req.GetBaselineMode(), branch, req.GetBaselineUntracked())
	if err != nil {
		return errors.Join(err, os.RemoveAll(path))
	}
	current.WorktreeMode = "worktree"
	current.WorktreePath = path
	current.Branch = branch
	current.BaseCommit = base
	current.OriginBranch = b.Status.Branch
	current.OriginHead = b.Status.HeadSHA
	current.BaselineRevision = b.Revision
	current.BaselineMode = req.GetBaselineMode()
	return nil
}
func (g *Gateway) bindThreadWorkspace(prepared *clefpb.Session) (*clefpb.Session, error) {
	sid := prepared.GetId()
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	sess := g.sessionsMeta[sid]
	if sess == nil || sess.GetArchived() || sess.GetWorktreePath() != "" || g.projectsMeta[sess.GetProjectId()] == nil || g.projectsMeta[sess.GetProjectId()].GetArchived() {
		return nil, errors.New("thread changed during preparation")
	}
	updated := proto.CloneOf(sess)
	updated.WorktreeMode = prepared.GetWorktreeMode()
	updated.WorktreePath = prepared.GetWorktreePath()
	updated.Branch = prepared.GetBranch()
	updated.BaseCommit = prepared.GetBaseCommit()
	updated.OriginBranch = prepared.GetOriginBranch()
	updated.OriginHead = prepared.GetOriginHead()
	updated.BaselineRevision = prepared.GetBaselineRevision()
	updated.BaselineMode = prepared.GetBaselineMode()
	g.sessionsMeta[sid] = updated
	return proto.CloneOf(updated), nil
}
