package isolation

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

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
	resolvedRepo := resolveWithExistingAncestor(cleanRepo)
	resolvedProjDir := resolveWithExistingAncestor(filepath.Join(m.WorktreesRoot(), pid))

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

func (m *WorktreeManager) parseDeleteSpec(spec WorktreeDeleteSpec) (parsedDeleteSpec, error) {
	pid, err := parseSafeSegment(spec.ProjectID, "project_id")
	if err != nil {
		return parsedDeleteSpec{}, err
	}
	repoDir, err := m.validateRepoDir(spec.RepoDir)
	if err != nil {
		return parsedDeleteSpec{}, err
	}
	rawID := strings.TrimSpace(spec.WorktreeID)
	rawPath := strings.TrimSpace(spec.Path)
	if rawID == "" && rawPath == "" {
		return parsedDeleteSpec{}, errors.New("worktree_id or path is required")
	}
	if rawID == "main" {
		return parsedDeleteSpec{}, errors.New("cannot delete main worktree")
	}
	if rawID != "" {
		if _, err := parseSafeSegment(rawID, "worktree_id"); err != nil {
			return parsedDeleteSpec{}, err
		}
	}
	if strings.ContainsAny(rawPath, "\x00\r\n") {
		return parsedDeleteSpec{}, errors.New("invalid path: control characters rejected")
	}
	return parsedDeleteSpec{
		projectID:  pid,
		repoDir:    repoDir,
		worktreeID: rawID,
		rawPath:    rawPath,
		force:      spec.Force,
	}, nil
}

func (m *WorktreeManager) resolveDeleteTarget(parsed parsedDeleteSpec, projDir string) (string, string, error) {
	if parsed.worktreeID != "" {
		return m.resolveDeleteByID(parsed, projDir)
	}
	return m.resolveDeleteByPath(parsed.rawPath, projDir)
}

func (m *WorktreeManager) resolveDeleteByID(parsed parsedDeleteSpec, projDir string) (string, string, error) {
	rawTarget := filepath.Join(projDir, parsed.worktreeID)
	resolvedTarget, err := m.verifyWorktreeTarget(rawTarget, projDir)
	if err != nil {
		return "", "", err
	}
	if parsed.rawPath == "" {
		return parsed.worktreeID, resolvedTarget, nil
	}
	resolvedArg, pErr := m.verifyWorktreeTarget(parsed.rawPath, projDir)
	if pErr != nil {
		return "", "", pErr
	}
	if resolvedArg != resolvedTarget {
		return "", "", errors.New("invalid path: does not match worktree_id")
	}
	return parsed.worktreeID, resolvedTarget, nil
}

func (m *WorktreeManager) resolveDeleteByPath(rawPath, projDir string) (string, string, error) {
	resolvedProjDir := resolveWithExistingAncestor(projDir)
	resolvedTarget, err := m.verifyWorktreeTarget(rawPath, projDir)
	if err != nil {
		return "", "", err
	}
	if filepath.Dir(resolvedTarget) != resolvedProjDir {
		return "", "", errors.New("invalid worktree path: must be a direct worktree directory")
	}
	wtID := filepath.Base(resolvedTarget)
	if wtID == "main" || wtID == "." || wtID == ".." {
		return "", "", errors.New("cannot delete main worktree")
	}
	return wtID, resolvedTarget, nil
}

func (m *WorktreeManager) addGitWorktree(ctx context.Context, parsed parsedCreateSpec, resolvedTarget string) error {
	out, err := m.runGit(ctx, parsed.repoDir, "worktree", "add", "-b", parsed.branch, resolvedTarget, parsed.baseRef)
	if err == nil {
		return nil
	}
	if parsed.explicit && m.branchExists(ctx, parsed.repoDir, parsed.branch) {
		out2, err2 := m.runGit(ctx, parsed.repoDir, "worktree", "add", resolvedTarget, parsed.branch)
		if err2 == nil {
			return nil
		}
		return fmt.Errorf("git worktree add failed: %w: %s", err2, strings.TrimSpace(out2))
	}
	return fmt.Errorf("git worktree add failed: %w: %s", err, strings.TrimSpace(out))
}

func (m *WorktreeManager) removeGitWorktree(ctx context.Context, repoDir, resolvedTarget string, force bool) error {
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	args = append(args, resolvedTarget)
	out, err := m.runGit(ctx, repoDir, args...)
	if err != nil {
		return fmt.Errorf("git worktree remove failed: %w: %s", err, strings.TrimSpace(out))
	}
	return nil
}

func (m *WorktreeManager) buildListedWorktree(
	ctx context.Context,
	projectID, resolvedRepo, resolvedProjDir string,
	entry porcelainWorktree,
) (WorktreeInfo, bool) {
	if entry.path == "" || entry.bare {
		return WorktreeInfo{}, false
	}
	resolvedPath := resolveWithExistingAncestor(filepath.Clean(entry.path))
	isMain := resolvedPath == resolvedRepo
	if !isMain && !isStrictChildPath(resolvedProjDir, resolvedPath) {
		return WorktreeInfo{}, false
	}
	id := filepath.Base(resolvedPath)
	if isMain {
		id = "main"
	}
	branch := entry.branch
	if entry.detached && branch == "" {
		branch = "detached"
	}
	return WorktreeInfo{
		ID:        id,
		ProjectID: projectID,
		Path:      resolvedPath,
		Branch:    branch,
		HeadSHA:   entry.headSHA,
		IsMain:    isMain,
		Dirty:     m.isDirty(ctx, resolvedPath),
	}, true
}

func (m *WorktreeManager) validateRepoDir(repoDir string) (string, error) {
	if strings.ContainsAny(repoDir, "\x00\r\n") {
		return "", errors.New("invalid repo directory: control characters rejected")
	}
	trimmed := strings.TrimSpace(repoDir)
	if trimmed == "" {
		return "", errors.New("project directory is required")
	}
	clean := filepath.Clean(trimmed)
	if err := sandbox.ValidateGrantPath(clean, m.userHome); err != nil {
		return "", err
	}
	info, err := os.Stat(clean)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("project directory is not a directory: %s", clean)
	}
	return clean, nil
}

func (m *WorktreeManager) projectWorktreesDir(projectID string) (string, error) {
	worktreesRoot := m.WorktreesRoot()
	projDir := filepath.Join(worktreesRoot, projectID)
	if _, err := m.verifyContainedPath(projDir, worktreesRoot); err != nil {
		return "", err
	}
	return projDir, nil
}

func (m *WorktreeManager) ensureProjectWorktreesDir(projectID string) (string, error) {
	projDir, err := m.projectWorktreesDir(projectID)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		return "", fmt.Errorf("create worktree dir: %w", err)
	}
	if _, err := m.verifyContainedPath(projDir, m.WorktreesRoot()); err != nil {
		return "", err
	}
	return projDir, nil
}

func (m *WorktreeManager) verifyWorktreeTarget(targetPath, projDir string) (string, error) {
	resolvedInProj, err := m.verifyContainedPath(targetPath, projDir)
	if err != nil {
		return "", err
	}
	if _, err := m.verifyContainedPath(resolvedInProj, m.WorktreesRoot()); err != nil {
		return "", err
	}
	return resolvedInProj, nil
}

func (m *WorktreeManager) verifyContainedPath(target, base string) (string, error) {
	if strings.ContainsAny(target, "\x00\r\n") {
		return "", errors.New("invalid worktree path: control characters rejected")
	}
	cleanBase := filepath.Clean(base)
	resolvedBase := resolveWithExistingAncestor(cleanBase)
	cleanTarget := filepath.Clean(target)
	if err := sandbox.ValidateGrantPath(cleanTarget, m.userHome); err != nil {
		return "", err
	}
	matchedBase, ok := matchContainedBase(cleanTarget, cleanBase, resolvedBase)
	if !ok {
		return "", fmt.Errorf("invalid worktree path: escapes sandbox worktrees root")
	}
	if err := rejectSymlinkInChain(matchedBase, cleanTarget); err != nil {
		return "", err
	}
	resolvedTarget := resolveWithExistingAncestor(cleanTarget)
	if err := sandbox.ValidateGrantPath(resolvedTarget, m.userHome); err != nil {
		return "", err
	}
	if !isStrictChildPath(resolvedBase, resolvedTarget) {
		return "", fmt.Errorf("invalid worktree path: symlink escapes sandbox worktrees root")
	}
	return resolvedTarget, nil
}

func matchContainedBase(cleanTarget, cleanBase, resolvedBase string) (string, bool) {
	if isStrictChildPath(cleanBase, cleanTarget) {
		return cleanBase, true
	}
	if resolvedBase != cleanBase && isStrictChildPath(resolvedBase, cleanTarget) {
		return resolvedBase, true
	}
	return "", false
}

func rejectSymlinkInChain(base, target string) error {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return fmt.Errorf("invalid worktree path: %w", err)
	}
	cur := base
	for part := range strings.SplitSeq(rel, string(filepath.Separator)) {
		if part == "" || part == "." {
			continue
		}
		cur = filepath.Join(cur, part)
		info, lErr := os.Lstat(cur)
		if lErr != nil {
			if os.IsNotExist(lErr) {
				return nil
			}
			return lErr
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return errors.New("invalid worktree path: symlink rejected")
		}
	}
	return nil
}

func (m *WorktreeManager) parseWorktreeName(projectID, raw string) (string, error) {
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", errors.New("invalid worktree name: control characters rejected")
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fmt.Sprintf("wt-%d", time.Now().UTC().UnixNano()), nil
	}
	if strings.Contains(trimmed, "..") || strings.ContainsAny(trimmed, `/\`) || strings.HasPrefix(trimmed, ".") {
		return "", errors.New("invalid worktree name: path traversal rejected")
	}
	probe := filepath.Join(m.WorktreesRoot(), projectID, trimmed)
	if err := sandbox.ValidateGrantPath(probe, m.userHome); err != nil {
		return "", err
	}
	slug := slugifyWorktreeName(trimmed)
	if slug == "" || slug == "main" {
		return "", errors.New("invalid worktree name")
	}
	if err := sandbox.ValidateGrantPath(filepath.Join(m.WorktreesRoot(), projectID, slug), m.userHome); err != nil {
		return "", err
	}
	return slug, nil
}

func parseSafeSegment(raw, label string) (string, error) {
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", fmt.Errorf("invalid %s: control characters rejected", label)
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%s is required", label)
	}
	if strings.Contains(trimmed, "..") || strings.ContainsAny(trimmed, `/\`) || strings.HasPrefix(trimmed, ".") {
		return "", fmt.Errorf("invalid %s: path traversal rejected", label)
	}
	if len(trimmed) > 64 {
		return "", fmt.Errorf("invalid %s: exceeds max length", label)
	}
	for _, r := range trimmed {
		if !isSafeIdentRune(r) {
			return "", fmt.Errorf("invalid %s: unsupported character", label)
		}
	}
	return trimmed, nil
}

func isSafeIdentRune(r rune) bool {
	if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
		return true
	}
	return r == '-' || r == '_' || r == '.'
}

func slugifyWorktreeName(raw string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(raw) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
		if b.Len() >= 48 {
			break
		}
	}
	return strings.Trim(b.String(), "-")
}

func parseGitRef(raw, fallback, label string) (string, error) {
	if strings.ContainsAny(raw, "\x00\r\n") {
		return "", fmt.Errorf("invalid %s: control characters rejected", label)
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback, nil
	}
	if hasUnsafeGitRefSyntax(trimmed) {
		return "", fmt.Errorf("invalid %s: unsafe git ref", label)
	}
	return trimmed, nil
}

func hasUnsafeGitRefSyntax(ref string) bool {
	if strings.HasPrefix(ref, "-") || strings.HasPrefix(ref, "/") || strings.HasSuffix(ref, "/") {
		return true
	}
	if strings.HasSuffix(ref, ".") || strings.HasSuffix(ref, ".lock") {
		return true
	}
	if strings.Contains(ref, "..") || strings.Contains(ref, "@{") || strings.Contains(ref, "//") {
		return true
	}
	return strings.ContainsAny(ref, " \t~^:?*[\\")
}

func (m *WorktreeManager) isGitRepo(ctx context.Context, dir string) bool {
	out, err := m.runGit(ctx, dir, "rev-parse", "--is-inside-work-tree")
	return err == nil && strings.TrimSpace(out) == "true"
}

func (m *WorktreeManager) hasGitHEAD(ctx context.Context, dir string) bool {
	_, err := m.runGit(ctx, dir, "rev-parse", "--verify", "HEAD")
	return err == nil
}

func (m *WorktreeManager) branchExists(ctx context.Context, dir, branch string) bool {
	_, err := m.runGit(ctx, dir, "show-ref", "--verify", "--quiet", "refs/heads/"+branch)
	return err == nil
}

func (m *WorktreeManager) headSHA(ctx context.Context, dir string) string {
	out, err := m.runGit(ctx, dir, "rev-parse", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

func (m *WorktreeManager) currentBranch(ctx context.Context, dir, fallback string) string {
	out, err := m.runGit(ctx, dir, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return fallback
	}
	branch := strings.TrimSpace(out)
	if branch == "" {
		return fallback
	}
	return branch
}

func (m *WorktreeManager) isDirty(ctx context.Context, dir string) bool {
	out, err := m.runGit(ctx, dir, "status", "--porcelain")
	if err != nil {
		return false
	}
	return strings.TrimSpace(out) != ""
}

func parsePorcelainWorktrees(raw string) []porcelainWorktree {
	var out []porcelainWorktree
	var cur *porcelainWorktree
	for line := range strings.SplitSeq(raw, "\n") {
		trimmed := strings.TrimRight(line, "\r")
		if trimmed == "" {
			if cur != nil {
				out = append(out, *cur)
				cur = nil
			}
			continue
		}
		cur = applyPorcelainLine(cur, trimmed)
	}
	if cur != nil {
		out = append(out, *cur)
	}
	return out
}

func applyPorcelainLine(cur *porcelainWorktree, line string) *porcelainWorktree {
	if path, ok := strings.CutPrefix(line, "worktree "); ok {
		return &porcelainWorktree{path: strings.TrimSpace(path)}
	}
	if cur == nil {
		return nil
	}
	if sha, ok := strings.CutPrefix(line, "HEAD "); ok {
		cur.headSHA = strings.TrimSpace(sha)
		return cur
	}
	if ref, ok := strings.CutPrefix(line, "branch "); ok {
		cur.branch = strings.TrimPrefix(strings.TrimSpace(ref), "refs/heads/")
		return cur
	}
	if line == "detached" {
		cur.detached = true
		return cur
	}
	if line == "bare" {
		cur.bare = true
	}
	return cur
}

func isStrictChildPath(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	if rel == "." || rel == ".." {
		return false
	}
	return !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func resolveWithExistingAncestor(clean string) string {
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		return filepath.Clean(resolved)
	}
	var tail []string
	cur := clean
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			return clean
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			parts := make([]string, 0, len(tail)+1)
			parts = append(parts, resolved)
			for _, t := range slices.Backward(tail) {
				parts = append(parts, t)
			}
			return filepath.Clean(filepath.Join(parts...))
		}
	}
}

func (spec WorktreeDeleteSpec) checkTarget(repoDir, wtID, resolvedTarget string) error {
	if resolvedTarget == resolveWithExistingAncestor(repoDir) {
		return errors.New("cannot delete main worktree")
	}
	for _, path := range spec.ProtectedPaths {
		resolved := resolveWithExistingAncestor(path)
		if resolvedTarget == resolved || isStrictChildPath(resolvedTarget, resolved) {
			return ErrWorktreeInUse
		}
	}
	if spec.SessionBranch != "" && spec.SessionBranch != "solir/"+wtID {
		return errors.New("worktree branch does not belong to session")
	}
	if _, statErr := os.Lstat(resolvedTarget); statErr != nil {
		if os.IsNotExist(statErr) {
			return fmt.Errorf("worktree %q not found: %w", wtID, os.ErrNotExist)
		}
		return statErr
	}
	return nil
}
