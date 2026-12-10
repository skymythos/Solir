package clef

import (
	"context"
	"fmt"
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
	return &clefpb.WorktreeListResponse{
		ProjectId: pid,
		Worktrees: out,
	}, nil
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
	wtID, deletedPath, err := mgr.Delete(ctx, isolation.WorktreeDeleteSpec{
		ProjectID:  pid,
		RepoDir:    repoDir,
		WorktreeID: in.GetWorktreeId(),
		Path:       in.GetPath(),
		Force:      in.GetForce(),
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
