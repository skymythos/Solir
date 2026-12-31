package orchestration

import (
	"context"
	"errors"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func localWorkspaceEnv(env clefpb.ExecutionEnvironment) bool {
	return env == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_LOCAL || env == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_UNSPECIFIED
}

func LocalWorkspaceProject(p *clefpb.Project) bool {
	return p != nil && p.Id != "" && p.Dir != "" && !p.Archived && localWorkspaceEnv(p.ExecutionEnv) && p.SshHostId == "" && p.ClusterId == ""
}

func CheckWorkspaceCreation(in *clefpb.CreateSessionRequest, project *clefpb.Project) error {
	if !localWorkspaceEnv(in.ExecutionEnv) || in.SshHostId != "" || in.ClusterId != "" || in.ParentSessionId != "" {
		return errors.New("a workspace must be a local top-level conversation")
	}
	if in.UseWorktree != (in.WorkspaceBranch != "") || (in.WorkspaceId != "" && in.WorkspaceBranch != "") {
		return errors.New("choose either a new workspace branch or an existing workspace")
	}
	if !LocalWorkspaceProject(project) {
		return errors.New("workspace requires an active local project")
	}
	return nil
}

func CheckWorkspaceReceipt(in *clefpb.CreateSessionRequest, sess *clefpb.Session) error {
	if in.UseWorktree && (sess.WorkspaceId != sess.Id || sess.Branch != in.WorkspaceBranch) {
		return errors.New("creation receipt belongs to a different branch")
	}
	if !in.UseWorktree && (sess.WorkspaceId != in.WorkspaceId || sess.WorktreeMode != "linked") {
		return errors.New("creation receipt belongs to a different workspace")
	}
	return nil
}

func CheckWorkspaceRoot(sessions map[string]*clefpb.Session, sess *clefpb.Session, project *clefpb.Project) error {
	if project == nil || sess == nil {
		return errors.New("workspace owner unavailable")
	}
	if sess.WorkspaceId == sess.Id {
		return CheckWorkspaceName(sessions, sess)
	}
	root := sessions[sess.WorkspaceId]
	if root == nil || !activeWorkspaceMember(root, project.Id) || root.ParentSessionId != "" {
		return errors.New("workspace owner unavailable")
	}
	if sess.ParentSessionId != "" && !workspaceParentMatches(sessions[sess.ParentSessionId], root) {
		return errors.New("parent session belongs to a different workspace")
	}
	if root.Id == project.MainSessionId {
		return nil
	}
	if !isolatedRoot(root) || root.WorktreePath == "" {
		return errors.New("choose a workspace root")
	}
	return nil
}

func activeWorkspaceMember(s *clefpb.Session, projectID string) bool {
	return !s.Archived && s.ProjectId == projectID && localWorkspaceEnv(s.ExecutionEnv) && s.SshHostId == ""
}

func workspaceParentMatches(parent, root *clefpb.Session) bool {
	if parent == nil || !activeWorkspaceMember(parent, root.ProjectId) {
		return false
	}
	return parent.Id == root.Id || parent.WorkspaceId == root.Id
}

func CheckWorkspaceName(sessions map[string]*clefpb.Session, sess *clefpb.Session) error {
	for _, existing := range sessions {
		if existing == nil {
			return errors.New("workspace session unavailable")
		}
		if existing.ProjectId != sess.ProjectId || existing.Archived || existing.WorktreeMode != "worktree" {
			continue
		}
		if workspaceBranchConflict(existing.Branch, sess.Branch) {
			return errors.New("workspace branch is already in use")
		}
	}
	return nil
}

func workspaceBranchConflict(a, b string) bool {
	return a == b || strings.HasPrefix(a, b+"/") || strings.HasPrefix(b, a+"/")
}

func PrepareWorkspace(ctx context.Context, runGit func(context.Context, string, ...string) (string, error), project *clefpb.Project, sess *clefpb.Session) error {
	if sess == nil || !LocalWorkspaceProject(project) {
		return errors.New("workspace project unavailable")
	}
	if sess.WorkspaceId != "" {
		if sess.WorkspaceId == sess.Id || sess.Branch != "" {
			return errors.New("invalid workspace link")
		}
		sess.WorktreeMode = "linked"
		return nil
	}
	if sess.ParentSessionId != "" {
		return errors.New("named workspaces cannot have a parent")
	}
	return checkWorkspaceBranch(ctx, runGit, project.GetDir(), sess.Branch)
}

func checkWorkspaceBranch(ctx context.Context, runGit func(context.Context, string, ...string) (string, error), dir, name string) error {
	checked, err := runGit(ctx, dir, "check-ref-format", "--branch", name)
	if err != nil || strings.TrimSpace(checked) != name || name == "" {
		return errors.New("invalid workspace branch")
	}
	refs, err := runGit(ctx, dir, "for-each-ref", "--format=%(refname)", "refs/heads/")
	if err != nil {
		return errors.New("cannot inspect project branches")
	}
	for ref := range strings.SplitSeq(refs, "\n") {
		if workspaceBranchConflict(strings.TrimPrefix(ref, "refs/heads/"), name) {
			return errors.New("branch is already in use by the project")
		}
	}
	return nil
}
