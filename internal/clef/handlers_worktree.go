package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func (g *Gateway) registerWorktreeHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_WORKTREE_LIST] = g.opWorktreeList
	g.handlers[clefpb.ClefOp_CLEF_OP_WORKTREE_CREATE] = g.opWorktreeCreate
	g.handlers[clefpb.ClefOp_CLEF_OP_WORKTREE_DELETE] = g.opWorktreeDelete
}

func (g *Gateway) worktreeManager() (*isolation.WorktreeManager, error) {
	if g.cfg.Policy == nil {
		return nil, fmt.Errorf("sandbox policy unavailable")
	}
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		return nil, err
	}
	return isolation.NewWorktreeManager(layout.Root, g.cfg.UserHome, projects.RunGit)
}

func (g *Gateway) resolveProjectRepoDir(projectID string) (string, string, error) {
	pid := strings.TrimSpace(projectID)
	if pid == "" {
		return "", "", fmt.Errorf("project_id is required")
	}
	dir := g.ProjectDir(pid)
	if dir == "" {
		return "", "", fmt.Errorf("project %q not found", pid)
	}
	return pid, dir, nil
}

func (g *Gateway) opWorktreeList(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.WorktreeListRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid, repoDir, err := g.resolveProjectRepoDir(in.GetProjectId())
	if err != nil {
		return nil, err
	}
	mgr, err := g.worktreeManager()
	if err != nil {
		return nil, err
	}
	items, err := mgr.List(ctx, pid, repoDir)
	if err != nil {
		return nil, err
	}
	out := make([]*clefpb.WorktreeInfo, 0, len(items))
	for _, item := range items {
		out = append(out, worktreeInfoToPB(item))
	}
	out = append(out, g.privateThreadWorkspaces(ctx, pid)...)
	return &clefpb.WorktreeListResponse{
		ProjectId: pid,
		Worktrees: out,
	}, nil
}

func (g *Gateway) privateThreadWorkspaces(ctx context.Context, pid string) []*clefpb.WorktreeInfo {
	g.stateMu.RLock()
	var candidates []*clefpb.Session
	for _, s := range g.sessionsMeta {
		if s.GetProjectId() == pid && s.GetBaselineRevision() != "" && !s.GetArchived() {
			candidates = append(candidates, s)
		}
	}
	g.stateMu.RUnlock()
	var out []*clefpb.WorktreeInfo
	for _, s := range candidates {
		if g.validateWorkspaceLocation(s) != nil {
			continue
		}
		path := s.GetWorktreePath()
		status, err := projects.RunGit(ctx, path, "status", "--porcelain")
		if err != nil {
			continue
		}
		out = append(out, &clefpb.WorktreeInfo{Id: s.GetId(), ProjectId: pid, Path: path, Branch: s.GetBranch(), HeadSha: projects.ResolveGitHead(ctx, path), Dirty: status != ""})
	}
	return out
}

func (g *Gateway) opWorktreeCreate(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "creating git worktrees requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.WorktreeCreateRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid, repoDir, err := g.resolveProjectRepoDir(in.GetProjectId())
	if err != nil {
		return nil, err
	}
	mgr, err := g.worktreeManager()
	if err != nil {
		return nil, err
	}
	info, err := mgr.Create(ctx, isolation.WorktreeCreateSpec{
		ProjectID: pid,
		RepoDir:   repoDir,
		Name:      in.GetName(),
		Branch:    in.GetBranch(),
		BaseRef:   in.GetBaseRef(),
	})
	if err != nil {
		return nil, err
	}
	return &clefpb.WorktreeCreateResponse{
		Worktree: worktreeInfoToPB(info),
	}, nil
}

func (g *Gateway) opWorktreeDelete(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "deleting git worktrees requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.WorktreeDeleteRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid, repoDir, err := g.resolveProjectRepoDir(in.GetProjectId())
	if err != nil {
		return nil, err
	}
	mgr, err := g.worktreeManager()
	if err != nil {
		return nil, err
	}
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	wtID, deletedPath, err := mgr.Delete(ctx, isolation.WorktreeDeleteSpec{
		ProtectedPaths: g.worktreeReferences(),
		ProjectID:      pid,
		RepoDir:        repoDir,
		WorktreeID:     in.GetWorktreeId(),
		Path:           in.GetPath(),
		Force:          in.GetForce(),
	})
	if err != nil {
		return nil, err
	}
	return &clefpb.WorktreeDeleteResponse{
		ProjectId:  pid,
		WorktreeId: wtID,
		Path:       deletedPath,
		Deleted:    true,
	}, nil
}

func worktreeInfoToPB(info isolation.WorktreeInfo) *clefpb.WorktreeInfo {
	return &clefpb.WorktreeInfo{
		Id:        info.ID,
		ProjectId: info.ProjectID,
		Path:      info.Path,
		Branch:    info.Branch,
		HeadSha:   info.HeadSHA,
		IsMain:    info.IsMain,
		Dirty:     info.Dirty,
	}
}

func (g *Gateway) registerSession(ctx context.Context, sess *clefpb.Session, mode string) error {
	if mode == "new_worktree" || mode == "branch_copy" {
		g.worktreeMu.Lock()
		defer g.worktreeMu.Unlock()
	}
	parent := g.sessionSnapshot(sess.GetParentSessionId())
	if sess.GetParentSessionId() != "" && (parent == nil || parent.GetArchived() || parent.GetProjectId() != sess.GetProjectId() || parent.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE) {
		return errors.New("parent session must belong to the same active local project")
	}
	if err := g.prepareSessionWorktree(ctx, sess, mode); err != nil {
		return err
	}
	g.stateMu.Lock()
	g.sessionsMeta[sess.GetId()] = sess
	g.stateMu.Unlock()
	return nil
}

func (g *Gateway) prepareSessionWorktree(ctx context.Context, sess *clefpb.Session, mode string) error {
	if sess.GetProjectId() != "" {
		sess.WorktreeMode = "direct"
	}
	switch mode {
	case "", "current":
	case "linked":
		if _, err := g.linkedWorkspace(sess); err != nil {
			return err
		}
		sess.WorktreeMode = "linked"
	case "branch_copy":
		_, dir, err := g.resolveWorkspaceActionDir(sess.ProjectId, sess.ParentSessionId)
		if err != nil {
			return err
		}
		return g.stageWorkspaceFrom(ctx, sess, &clefpb.SendPromptRequest{BaselineMode: "current"}, dir)
	case "same_worktree":
		return errors.New("a fork cannot share an existing thread workspace")
	case "new_worktree":
		return g.stageThreadWorkspace(ctx, sess, &clefpb.SendPromptRequest{BaselineMode: "head"})
	default:
		return fmt.Errorf("unknown worktree mode %q", mode)
	}
	return nil
}

func (g *Gateway) worktreeReferences() []string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	var paths []string
	for _, sess := range g.sessionsMeta {
		if path := sess.GetWorktreePath(); path != "" {
			paths = append(paths, path)
		}
	}
	for _, proj := range g.projectsMeta {
		paths = append(paths, proj.GetDir())
		paths = append(paths, proj.GetDirs()...)
	}
	return paths
}

func (g *Gateway) cleanupSessionWorktree(ctx context.Context, sess *clefpb.Session, repoDir string) {
	if sess.GetBaselineRevision() != "" || sess.GetWorktreeMode() != "worktree" || sess.GetWorktreePath() == "" {
		return
	}
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	mgr, err := g.worktreeManager()
	if err == nil {
		_, _, err = mgr.Delete(ctx, isolation.WorktreeDeleteSpec{
			ProjectID: sess.GetProjectId(), RepoDir: repoDir, Path: sess.GetWorktreePath(),
			Force: true, SessionBranch: sess.GetBranch(), ProtectedPaths: g.worktreeReferences(),
		})
	}
	if err != nil && !errors.Is(err, isolation.ErrWorktreeInUse) && !errors.Is(err, os.ErrNotExist) {
		slog.Warn("remove session worktree failed", "sessionId", sess.GetId(), "err", err)
	}
}
