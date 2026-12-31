package clef

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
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
	if err := orchestration.CheckWorkspaceLocation(g.ProjectDir(sess.GetProjectId()), sess); err != nil {
		return err
	}
	if sess.GetBaselineRevision() == "" {
		return nil
	}
	expected, err := g.threadWorkspacePath(sess)
	if err != nil {
		return err
	}
	dir := sess.GetWorktreePath()
	if err := orchestration.CheckWorkspaceRepository(dir, expected); err != nil {
		return err
	}
	return projects.VerifyBaseline(dir, sess.GetBaselineRevision(), sess.GetBranch(), sess.GetBaseCommit())
}

func workspaceRootsOverlap(a, b string) bool { return orchestration.WorkspaceRootsOverlap(a, b) }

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
	if sess.WorkspaceId != "" {
		return g.workspaceRootDir(sess)
	}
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
	if current.WorkspaceId == current.Id && current.Branch != "" {
		branch = current.Branch
	}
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
	updated, err := orchestration.BindThreadWorkspace(sess, prepared, g.projectsMeta[sess.GetProjectId()])
	if err != nil {
		return nil, err
	}
	g.sessionsMeta[sid] = updated
	return proto.CloneOf(updated), nil
}

func (g *Gateway) createWorkspaceSession(ctx context.Context, conn *peerConn, in *clefpb.CreateSessionRequest, key string) (*clefpb.Session, error) {
	if conn == nil || !localReviewPeer(conn.peer) {
		return nil, nativeHostRequired("creating a workspace requires the local host")
	}
	if err := orchestration.CheckWorkspaceCreation(in, g.projectSnapshot(in.ProjectId)); err != nil {
		return nil, err
	}
	sess, err := g.createLocalThread(ctx, in, key)
	if err != nil {
		return nil, err
	}
	if err := orchestration.CheckWorkspaceReceipt(in, sess); err != nil {
		return nil, err
	}
	if _, err := g.workspaceRootDir(sess); err != nil {
		return nil, err
	}
	return sess, nil
}

func localWorkspaceProject(p *clefpb.Project) bool {
	return orchestration.LocalWorkspaceProject(p)
}

func (g *Gateway) registerWorkspaceSession(ctx context.Context, sess *clefpb.Session) error {
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	project := g.projectSnapshot(sess.ProjectId)
	if project == nil {
		return errors.New("workspace project unavailable")
	}
	if err := orchestration.PrepareWorkspace(ctx, projects.RunGit, project, sess); err != nil {
		return err
	}
	if sess.WorkspaceId != "" {
		if _, err := g.workspaceRootDir(sess); err != nil {
			return err
		}
		return g.commitWorkspaceSession(ctx, sess, project)
	}
	g.stateMu.RLock()
	err := g.checkWorkspaceNameLocked(sess)
	g.stateMu.RUnlock()
	if err != nil {
		return err
	}
	sess.WorkspaceId = sess.Id
	if err := g.stageWorkspaceFrom(ctx, sess, &clefpb.SendPromptRequest{BaselineMode: "head"}, project.Dir); err != nil {
		return err
	}
	if err := g.commitWorkspaceSession(ctx, sess, project); err != nil {
		return errors.Join(err, os.RemoveAll(sess.WorktreePath))
	}
	return nil
}

func (g *Gateway) commitWorkspaceSession(ctx context.Context, sess *clefpb.Session, project *clefpb.Project) error {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if g.projectsMeta[sess.ProjectId] != project || !localWorkspaceProject(project) || g.sessionsMeta[sess.Id] != nil {
		return errors.New("project or session changed during workspace creation")
	}
	if err := orchestration.CheckWorkspaceRoot(g.sessionsMeta, sess, project); err != nil {
		return err
	}
	g.sessionsMeta[sess.Id] = sess
	return nil
}

func (g *Gateway) checkWorkspaceNameLocked(sess *clefpb.Session) error {
	return orchestration.CheckWorkspaceName(g.sessionsMeta, sess)
}

const workspaceMode = "workspace"

func (g *Gateway) workspaceCoordinator(s *clefpb.Session) bool {
	return s != nil && g.localProjectThread(s) && s.ProjectId != "" && s.ParentSessionId == "" && !s.SideChat && (g.isProjectMainChatSession(s) || s.WorkspaceId != "")
}

func (g *Gateway) workspaceRootDir(s *clefpb.Session) (string, error) {
	if s == nil || !g.localProjectThread(s) || s.SideChat || s.Id == "" || s.ClusterId != "" {
		return "", errors.New("an active local workspace is required")
	}
	project := g.projectSnapshot(s.ProjectId)
	if project == nil || !localWorkspaceProject(project) {
		return "", errors.New("workspace project unavailable")
	}
	root, err := g.activeSession(workspaceOwnerID(s))
	if err != nil {
		return "", err
	}
	if root.ProjectId != project.Id || !g.workspaceCoordinator(root) || root.ClusterId != "" {
		return "", errors.New("invalid workspace owner")
	}
	return orchestration.ResolveWorkspaceRoot(project, root, s, g.resolveWritableSessionDir)
}

func dispatchMode(mode string) bool { return mode == "coordinate" || mode == workspaceMode }

const workspaceConversationPrompt = "Work directly in the selected directory. For independent tasks use project_dispatch_thread with wait=false. All assignments share this directory and the conversation permission policy. Set use_worktree=true for edits or commands requiring write access, false for read-only work. Writers run in sequence. Dispatch independent assignments together, then end this turn without polling. Solir will resume the conversation when all tasks finish. Do not start another checkout or merge changes unless explicitly requested."

func (g *Gateway) activeWorkspaceCoordinator(s *clefpb.Session) bool {
	mode, _ := g.turnModes.Load(s.GetId())
	return mode == workspaceMode && g.workspaceCoordinator(s)
}

func (g *Gateway) manualWorkspace(s *clefpb.Session) bool {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	return g.ledger.Manual(s.GetProjectId())
}

func (g *Gateway) dispatchCoordinator(s *clefpb.Session) bool {
	return g.orch != nil && g.cfg.Sessions != nil && g.workspaceCoordinator(s)
}

func (g *Gateway) checkWorkspaceAssignment(parentID, childID string) error {
	parent, child := g.sessionSnapshot(parentID), g.sessionSnapshot(childID)
	active := g.activeWorkspaceCoordinator(parent)
	if !active && child.GetWorkspaceId() == "" {
		return nil
	}
	if !active || child.GetParentSessionId() != parentID || child.GetWorkspaceId() != workspaceOwnerID(parent) || child.GetWorktreeMode() != "linked" {
		return errors.New("workspace assignment changed")
	}
	_, err := g.workspaceRootDir(child)
	return err
}

func (g *Gateway) reviewRunForRoot(root *clefpb.Session) *clefpb.TurnEvent {
	if root.WorkspaceId != root.Id {
		return root.GetLatestRun()
	}
	return g.workspaceWriters.ReviewRun(root, g.coordinatorThreads(root.ProjectId, ""), g.threadBusy, g.runSnapshot)
}

func workspaceOwnerID(s *clefpb.Session) string { return orchestration.WorkspaceOwnerID(s) }
