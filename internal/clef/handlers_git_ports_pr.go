package clef

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

const (
	gitList   = "list"
	gitLog    = "log"
	gitSource = "source"
)

func (g *Gateway) registerGitPortsPRHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_STATUS] = g.opGitStatus
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE] = g.opReviewMutation
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_CHANGE_HUNK] = g.opReviewMutation
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_DISCARD] = g.opReviewMutation
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_COMMIT] = g.opReviewMutation
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_BRANCHES] = g.opGitBranches
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_STASH] = g.opGitStash
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC] = g.opGitLogAndSync
	g.handlers[clefpb.ClefOp_CLEF_OP_COORDINATION_SETTINGS] = g.opCoordinationSettings
	g.handlers[clefpb.ClefOp_CLEF_OP_COORDINATION_RESOLVE] = g.opCoordinationResolve
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_GET] = g.opProjectConfigGet
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_RUN_SCRIPT] = g.opProjectConfigRunScript
	g.handlers[clefpb.ClefOp_CLEF_OP_PORTS_LIST] = g.opPortsList
	g.handlers[clefpb.ClefOp_CLEF_OP_PORTS_KILL] = g.opPortsKill
	g.handlers[clefpb.ClefOp_CLEF_OP_GITHUB_PR_REVIEW] = g.opGitHubReview
	g.handlers[clefpb.ClefOp_CLEF_OP_GITHUB_PR_STATUS] = g.opGitHubPRStatus
	g.handlers[clefpb.ClefOp_CLEF_OP_GITHUB_PR_CREATE] = g.opGitHubPRCreate
}

func (g *Gateway) resolveSessionDir(projectID, sessionID string) (string, error) {
	_, dir, err := g.resolveWorkspaceActionDir(projectID, sessionID)
	return dir, err
}

func (g *Gateway) resolveWorkspaceActionDir(projectID, sessionID string) (string, string, error) {
	pid := strings.TrimSpace(projectID)
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return g.resolveLocalProjectDir(pid)
	}
	sess, remote := g.isRemoteSession(sid)
	if sess == nil || remote || sess.GetProjectId() == "" {
		return "", "", fmt.Errorf("local workspace unavailable for session %q", sid)
	}
	if pid != "" && pid != sess.GetProjectId() {
		return "", "", errors.New("session does not belong to the requested project")
	}
	pid, dir, err := g.resolveLocalProjectDir(sess.GetProjectId())
	if err != nil {
		return "", "", err
	}
	if sess.WorktreeMode == "linked" {
		linked, linkErr := g.linkedWorkspace(sess)
		return pid, linked, linkErr
	}
	wt := strings.TrimSpace(sess.GetWorktreePath())
	if wt == "" && sess.GetWorktreeMode() != "worktree" {
		return pid, dir, nil
	}
	if err := g.validateWorkspaceLocation(sess); err != nil {
		return "", "", err
	}
	return pid, wt, nil
}

func (g *Gateway) resolveLocalProjectDir(pid string) (string, string, error) {
	if pid == "" {
		return "", "", errors.New("project_id is required")
	}
	project, remote := g.isRemoteProject(pid)
	if project == nil || remote || strings.TrimSpace(project.GetDir()) == "" {
		return "", "", fmt.Errorf("local project %q not found", pid)
	}
	return pid, project.GetDir(), nil
}

func (g *Gateway) opGitStatus(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.GitStatusRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForWorkspace(in.GetProjectId(), in.GetSessionId()); hostID != "" {
		var resp clefpb.GitStatusResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_GIT_STATUS, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	_, dir, err := g.resolveWorkspaceActionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if in.GetInspectBaseline() {
		if in.SessionId != "" && !g.canInspectLinkedBaseline(conn, &in) {
			return nil, errors.New("baseline inspection requires the source project or a local linked session")
		}
		base, err := projects.InspectBaseline(ctx, dir)
		if err != nil {
			return nil, err
		}
		out := gitStatusToPB(base.Status)
		out.BaselineRevision = base.Revision
		return out, nil
	}
	st, err := projects.GitStatus(ctx, dir)
	if err != nil {
		return nil, err
	}
	return gitStatusToPB(st), nil
}

type gitActionRequest interface {
	workspaceRequest
	GetAction() string
}

func gitWritesWorkspace(action string) bool {
	return action != "" && action != gitList && action != gitLog
}

func (g *Gateway) gitOperationDir(in gitActionRequest) (string, error) {
	if gitWritesWorkspace(in.GetAction()) {
		return g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	}
	return g.resolveSessionDir(in.GetProjectId(), in.GetSessionId())
}

func (g *Gateway) opGitBranches(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git branch operations require local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitBranchesRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.RootKey != "" {
		if in.Action != gitList {
			return nil, protectedReview()
		}
		loc, err := g.reviewLocation(ctx, conn, in.ProjectId, in.SessionId, in.RootKey)
		if err != nil {
			return nil, err
		}
		return runBranches(ctx, loc.dir, &in)
	}
	if hostID := g.sshHostForWorkspace(in.GetProjectId(), in.GetSessionId()); hostID != "" {
		var resp clefpb.GitBranchesResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_GIT_BRANCHES, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	if gitWritesWorkspace(in.GetAction()) {
		g.worktreeMu.Lock()
		defer g.worktreeMu.Unlock()
	}
	dir, err := g.gitOperationDir(&in)
	if err != nil {
		return nil, err
	}
	return runBranches(ctx, dir, &in)
}

func runBranches(ctx context.Context, dir string, in *clefpb.GitBranchesRequest) (*clefpb.GitBranchesResponse, error) {
	res, err := projects.GitBranches(ctx, dir, in.GetAction(), in.GetBranchName(), in.GetStartPoint(), in.GetForce())
	if err != nil {
		return nil, err
	}
	branches := make([]*clefpb.GitBranchInfo, 0, len(res.Branches))
	for _, b := range res.Branches {
		branches = append(branches, &clefpb.GitBranchInfo{
			Name:            b.Name,
			Current:         b.Current,
			Upstream:        b.Upstream,
			HeadSha:         b.HeadSHA,
			Merged:          b.Merged,
			UnmergedCommits: clampInt32(b.UnmergedCommits),
		})
	}
	return &clefpb.GitBranchesResponse{
		RootKey:             in.RootKey,
		CurrentBranch:       res.CurrentBranch,
		Branches:            branches,
		RefusedUnmergedWork: res.RefusedUnmergedWork,
		Detail:              res.Detail,
	}, nil
}

func (g *Gateway) opGitStash(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git stash operations require local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitStashRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	dir, err := g.gitOperationDir(&in)
	if err != nil {
		return nil, err
	}
	res, err := projects.GitStash(ctx, dir, in.GetAction(), in.GetMessage(), in.GetRef())
	if err != nil {
		return nil, err
	}
	entries := make([]*clefpb.GitStashEntry, 0, len(res.Entries))
	for _, e := range res.Entries {
		entries = append(entries, &clefpb.GitStashEntry{
			Ref:       e.Ref,
			Message:   e.Message,
			CreatedAt: e.CreatedAt,
		})
	}
	return &clefpb.GitStashResponse{
		Entries: entries,
		Detail:  res.Detail,
	}, nil
}

func (g *Gateway) opGitLogAndSync(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git log and sync operations require local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitLogAndSyncRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.GetRootKey() != "" || in.Action == gitSource {
		return g.repositoryLog(ctx, conn, &in)
	}
	if hostID := g.sshHostForWorkspace(in.GetProjectId(), in.GetSessionId()); hostID != "" {
		var resp clefpb.GitLogAndSyncResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	dir, err := g.gitOperationDir(&in)
	if err != nil {
		return nil, err
	}
	return readGitLog(ctx, dir, &in)
}

func readGitLog(ctx context.Context, dir string, in *clefpb.GitLogAndSyncRequest) (*clefpb.GitLogAndSyncResponse, error) {
	res, err := projects.GitLogAndSync(ctx, dir, in.GetAction(), int(in.GetLimit()))
	if err != nil {
		return nil, err
	}
	commits := make([]*clefpb.GitCommitEntry, 0, len(res.Commits))
	for _, c := range res.Commits {
		commits = append(commits, &clefpb.GitCommitEntry{
			Sha:        c.SHA,
			ShortSha:   c.ShortSHA,
			Subject:    c.Subject,
			Author:     c.Author,
			AuthoredAt: c.AuthoredAt,
		})
	}
	return &clefpb.GitLogAndSyncResponse{
		RootKey: in.RootKey,
		Commits: commits,
		Detail:  res.Detail,
	}, nil
}

func (g *Gateway) opPortsList(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PortsListRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	entries, err := projects.ListListeningPorts(ctx, g.snapshotProjectDirs())
	if err != nil {
		return nil, err
	}
	filterProjectID := strings.TrimSpace(in.GetProjectId())
	out := make([]*clefpb.ListeningPortEntry, 0, len(entries))
	for _, e := range entries {
		if filterProjectID != "" && e.ProjectID != filterProjectID {
			continue
		}
		out = append(out, &clefpb.ListeningPortEntry{
			Port:         clampInt32(e.Port),
			Address:      e.Address,
			Pid:          clampInt32(e.PID),
			Command:      e.Command,
			Cwd:          e.Cwd,
			ProjectId:    e.ProjectID,
			Url:          e.URL,
			OwnedBySolir: e.OwnedBySolir,
		})
	}
	return &clefpb.PortsListResponse{Ports: out}, nil
}

func (g *Gateway) opPortsKill(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "stopping local processes requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.PortsKillRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	protected := g.collectProtectedHostPIDs(conn)
	if err := projects.KillListeningPort(int(in.GetPid()), protected); err != nil {
		return nil, err
	}
	return &clefpb.PortsKillResponse{
		Killed: true,
		Pid:    in.GetPid(),
		Detail: "sent SIGTERM",
	}, nil
}

func (g *Gateway) opGitHubPRStatus(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.GitHubPullRequestStatusRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	_, dir, err := g.resolveWorkspaceActionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	st, err := projects.InspectGitHubPR(ctx, dir)
	if err != nil {
		return nil, err
	}
	return gitHubPRStatusToPB(st), nil
}

func (g *Gateway) opGitHubPRCreate(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "creating GitHub pull requests requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitHubPullRequestCreateRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	dir, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	st, err := projects.CreateGitHubPR(ctx, dir, in.GetTitle(), in.GetBody(), in.GetBaseBranch(), in.GetDraft())
	if err != nil {
		return nil, err
	}
	return gitHubPRStatusToPB(st), nil
}

func (g *Gateway) snapshotProjectDirs() map[string]string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	out := make(map[string]string, len(g.projectsMeta))
	for id, proj := range g.projectsMeta {
		if proj != nil && strings.TrimSpace(proj.GetDir()) != "" {
			out[id] = proj.GetDir()
		}
	}
	return out
}

func (g *Gateway) collectProtectedHostPIDs(conn *peerConn) map[int]bool {
	protected := map[int]bool{
		os.Getpid():  true,
		os.Getppid(): true,
	}
	if conn != nil && conn.peer.PeerPID > 1 {
		protected[conn.peer.PeerPID] = true
	}
	for _, p := range g.snapshotPeers() {
		if p != nil && p.peer.PeerPID > 1 {
			protected[p.peer.PeerPID] = true
		}
	}
	return protected
}

func gitStatusToPB(st projects.GitStatusResult) *clefpb.GitStatusResponse {
	files := make([]*clefpb.GitFileStatus, 0, len(st.Files))
	for _, f := range st.Files {
		files = append(files, &clefpb.GitFileStatus{
			Path:         f.Path,
			StagedCode:   f.StagedCode,
			UnstagedCode: f.UnstagedCode,
			Untracked:    f.Untracked,
			Conflicted:   f.Conflicted,
			Additions:    clampInt32(f.Additions),
			Deletions:    clampInt32(f.Deletions),
		})
	}
	return &clefpb.GitStatusResponse{
		IsGitRepo:  st.IsGitRepo,
		Branch:     st.Branch,
		Upstream:   st.Upstream,
		Ahead:      clampInt32(st.Ahead),
		Behind:     clampInt32(st.Behind),
		HeadSha:    st.HeadSHA,
		Files:      files,
		StashCount: clampInt32(st.StashCount),
	}
}

func gitHubPRStatusToPB(st projects.GitHubPRStatus) *clefpb.GitHubPullRequestStatusResponse {
	checks := make([]*clefpb.GitHubCheckRun, 0, len(st.Checks))
	for _, c := range st.Checks {
		checks = append(checks, &clefpb.GitHubCheckRun{
			Name:       c.Name,
			Status:     c.Status,
			Conclusion: c.Conclusion,
			DetailsUrl: c.DetailsURL,
		})
	}
	return &clefpb.GitHubPullRequestStatusResponse{
		GhAvailable:    st.GHAvailable,
		HasPr:          st.HasPR,
		Number:         clampInt32(st.Number),
		Title:          st.Title,
		State:          st.State,
		Url:            st.URL,
		HeadBranch:     st.HeadBranch,
		BaseBranch:     st.BaseBranch,
		Mergeable:      st.Mergeable,
		ReviewDecision: st.ReviewDecision,
		IsDraft:        st.IsDraft,
		Checks:         checks,
		Detail:         st.Detail,
	}
}
