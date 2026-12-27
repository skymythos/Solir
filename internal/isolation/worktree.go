package isolation

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type GitRunner func(ctx context.Context, dir string, args ...string) (string, error)

type WorktreeInfo struct {
	ID        string
	ProjectID string
	Path      string
	Branch    string
	HeadSHA   string
	IsMain    bool
	Dirty     bool
}

type WorktreeCreateSpec struct {
	ProjectID string
	RepoDir   string
	Name      string
	Branch    string
	BaseRef   string
}

var ErrWorktreeInUse = errors.New("worktree is in use")

type WorktreeDeleteSpec struct {
	ProtectedPaths []string
	SessionBranch  string
	ProjectID      string
	RepoDir        string
	WorktreeID     string
	Path           string
	Force          bool
}

type WorktreeManager struct {
	sandboxRoot string
	userHome    string
	runGit      GitRunner
}

type parsedCreateSpec struct {
	projectID string
	repoDir   string
	name      string
	branch    string
	baseRef   string
	explicit  bool
}

type parsedDeleteSpec struct {
	projectID  string
	repoDir    string
	worktreeID string
	rawPath    string
	force      bool
}

type porcelainWorktree struct {
	path     string
	headSHA  string
	branch   string
	detached bool
	bare     bool
}

func NewWorktreeManager(sandboxRoot, userHome string, runGit GitRunner) (*WorktreeManager, error) {
	if strings.ContainsAny(sandboxRoot, "\x00\r\n") {
		return nil, errors.New("invalid sandbox root: control characters rejected")
	}
	cleanRoot := filepath.Clean(strings.TrimSpace(sandboxRoot))
	if cleanRoot == "" || cleanRoot == "." || cleanRoot == "/" {
		return nil, errors.New("sandbox root path is invalid")
	}
	if err := sandbox.ValidateGrantPath(cleanRoot, userHome); err != nil {
		return nil, err
	}
	if runGit == nil {
		return nil, errors.New("git runner is required")
	}
	return &WorktreeManager{
		sandboxRoot: cleanRoot,
		userHome:    strings.TrimSpace(userHome),
		runGit:      runGit,
	}, nil
}

func (m *WorktreeManager) WorktreesRoot() string {
	return filepath.Join(m.sandboxRoot, "worktrees")
}

func (m *WorktreeManager) List(ctx context.Context, projectID, repoDir string) ([]WorktreeInfo, error) {
	pid, err := parseSafeSegment(projectID, "project_id")
	if err != nil {
		return nil, err
	}
	cleanRepo, err := m.validateRepoDir(repoDir)
	if err != nil {
		return nil, err
	}
	if !m.isGitRepo(ctx, cleanRepo) {
		return []WorktreeInfo{}, nil
	}
	out, err := m.runGit(ctx, cleanRepo, "worktree", "list", "--porcelain")
	if err != nil {
		return nil, fmt.Errorf("git worktree list failed: %w: %s", err, strings.TrimSpace(out))
	}
	parsed := parsePorcelainWorktrees(out)
	resolvedRepo := sandbox.ResolveWithExistingAncestor(cleanRepo)
	resolvedProjDir := sandbox.ResolveWithExistingAncestor(filepath.Join(m.WorktreesRoot(), pid))

	items := make([]WorktreeInfo, 0, len(parsed))
	for _, entry := range parsed {
		info, ok := m.buildListedWorktree(ctx, pid, resolvedRepo, resolvedProjDir, entry)
		if !ok {
			continue
		}
		items = append(items, info)
	}
	return items, nil
}

func (m *WorktreeManager) PrivateWorkspacePath(projectID, sessionID string) (string, error) {
	pid, err := parseSafeSegment(projectID, "project_id")
	if err != nil {
		return "", err
	}
	sid, err := parseSafeSegment(sessionID, "session_id")
	if err != nil {
		return "", err
	}
	root, err := m.ensureProjectWorktreesDir(pid)
	if err != nil {
		return "", err
	}
	return m.verifyWorktreeTarget(filepath.Join(root, sid), root)
}

func (m *WorktreeManager) Create(ctx context.Context, spec WorktreeCreateSpec) (WorktreeInfo, error) {
	parsed, err := m.parseCreateSpec(spec)
	if err != nil {
		return WorktreeInfo{}, err
	}
	if !m.isGitRepo(ctx, parsed.repoDir) {
		return WorktreeInfo{}, errors.New("project directory is not a git repository")
	}
	if !m.hasGitHEAD(ctx, parsed.repoDir) {
		return WorktreeInfo{}, errors.New("git repository has no HEAD commit")
	}
	projDir, err := m.ensureProjectWorktreesDir(parsed.projectID)
	if err != nil {
		return WorktreeInfo{}, err
	}
	rawTarget := filepath.Join(projDir, parsed.name)
	resolvedTarget, err := m.verifyWorktreeTarget(rawTarget, projDir)
	if err != nil {
		return WorktreeInfo{}, err
	}
	if _, statErr := os.Lstat(resolvedTarget); statErr == nil {
		return WorktreeInfo{}, fmt.Errorf("worktree %q already exists: %w", parsed.name, os.ErrExist)
	}
	if err := m.addGitWorktree(ctx, parsed, resolvedTarget); err != nil {
		return WorktreeInfo{}, err
	}
	if _, err := m.verifyWorktreeTarget(resolvedTarget, projDir); err != nil {
		return WorktreeInfo{}, err
	}
	return WorktreeInfo{
		ID:        parsed.name,
		ProjectID: parsed.projectID,
		Path:      resolvedTarget,
		Branch:    m.currentBranch(ctx, resolvedTarget, parsed.branch),
		HeadSHA:   m.headSHA(ctx, resolvedTarget),
		IsMain:    false,
		Dirty:     m.isDirty(ctx, resolvedTarget),
	}, nil
}

func (m *WorktreeManager) Delete(ctx context.Context, spec WorktreeDeleteSpec) (string, string, error) {
	parsed, err := m.parseDeleteSpec(spec)
	if err != nil {
		return "", "", err
	}
	projDir, err := m.projectWorktreesDir(parsed.projectID)
	if err != nil {
		return "", "", err
	}
	wtID, resolvedTarget, err := m.resolveDeleteTarget(parsed, projDir)
	if err != nil {
		return "", "", err
	}
	if err := spec.checkTarget(parsed.repoDir, wtID, resolvedTarget); err != nil {
		return "", "", err
	}
	if err := m.removeGitWorktree(ctx, parsed.repoDir, resolvedTarget, parsed.force); err != nil {
		return "", "", err
	}
	if spec.SessionBranch != "" {
		if out, err := m.runGit(ctx, parsed.repoDir, "branch", "-D", "--", spec.SessionBranch); err != nil {
			return "", "", fmt.Errorf("git branch delete failed: %w: %s", err, strings.TrimSpace(out))
		}
	}
	return wtID, resolvedTarget, nil
}

func (m *WorktreeManager) parseCreateSpec(spec WorktreeCreateSpec) (parsedCreateSpec, error) {
	pid, err := parseSafeSegment(spec.ProjectID, "project_id")
	if err != nil {
		return parsedCreateSpec{}, err
	}
	repoDir, err := m.validateRepoDir(spec.RepoDir)
	if err != nil {
		return parsedCreateSpec{}, err
	}
	name, err := m.parseWorktreeName(pid, spec.Name)
	if err != nil {
		return parsedCreateSpec{}, err
	}
	explicitBranch := strings.TrimSpace(spec.Branch) != ""
	branch, err := parseGitRef(spec.Branch, "solir/"+name, "branch")
	if err != nil {
		return parsedCreateSpec{}, err
	}
	baseRef, err := parseGitRef(spec.BaseRef, "HEAD", "base_ref")
	if err != nil {
		return parsedCreateSpec{}, err
	}
	return parsedCreateSpec{
		projectID: pid,
		repoDir:   repoDir,
		name:      name,
		branch:    branch,
		baseRef:   baseRef,
		explicit:  explicitBranch,
	}, nil
}
