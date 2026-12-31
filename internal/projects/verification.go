package projects

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const (
	maxVerificationPatchBytes = 48000
	minVerificationSHA        = 10
)

type ThreadPatch struct {
	ReviewRevision string
	Paths          []string
	Diff           string
}

type verificationIndex struct {
	dir  string
	file string
}

func (i verificationIndex) git(ctx context.Context, input, operation string, args ...string) (string, error) {
	cmd := gitCommand(ctx, i.dir, append([]string{operation}, args...)...)
	cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+i.file)
	cmd.Stdin = strings.NewReader(input)
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("verification %s: %w", operation, err)
	}
	return string(out), nil
}

func ReviewThread(ctx context.Context, dir, base string) (ThreadPatch, error) {
	version, err := ReadReviewVersion(ctx, dir, base)
	if err != nil {
		return ThreadPatch{}, err
	}
	patch, err := SnapshotThread(ctx, dir, base)
	if err != nil {
		return ThreadPatch{}, err
	}
	patch.ReviewRevision = version.Revision
	return patch, nil
}

func SnapshotThread(ctx context.Context, dir, base string) (ThreadPatch, error) {
	tmp, err := os.MkdirTemp("", "solir-index-")
	if err != nil {
		return ThreadPatch{}, err
	}
	defer removeVerificationIndex(tmp)
	idx := verificationIndex{dir, filepath.Join(tmp, "index")}
	if _, err = idx.git(ctx, "", "read-tree", "HEAD"); err != nil {
		return ThreadPatch{}, err
	}
	if _, err = idx.git(ctx, "", "add", "-A", "--", "."); err != nil {
		return ThreadPatch{}, err
	}
	return idx.patch(ctx, base)
}

func (idx verificationIndex) patch(ctx context.Context, base string) (ThreadPatch, error) {
	raw, err := idx.git(ctx, "", "diff", "--cached", "--no-renames", "--name-only", "-z", base, "--")
	if err != nil {
		return ThreadPatch{}, err
	}
	if raw == "" {
		return ThreadPatch{}, errors.New("no changes to verify")
	}
	paths := strings.Split(strings.TrimSuffix(raw, "\x00"), "\x00")
	for _, p := range paths {
		if !reviewablePath(p) {
			return ThreadPatch{}, fmt.Errorf("cannot verify path %q", p)
		}
	}
	patch, err := idx.git(ctx, "", "diff", "--cached", "--no-textconv", "--no-ext-diff", "--no-renames", "--full-index", "--binary", base, "--")
	if err != nil {
		return ThreadPatch{}, err
	}
	if len(patch) > maxVerificationPatchBytes || !utf8.ValidString(patch) || strings.Contains(patch, "\nGIT binary patch\n") {
		return ThreadPatch{}, errors.New("complete text diff required for automatic review")
	}
	return ThreadPatch{Paths: paths, Diff: patch}, nil
}

func reviewablePath(p string) bool {
	switch strings.ToLower(filepath.Base(p)) {
	case ".gitattributes", ".gitmodules", "solir.yaml", "solir.yml":
		return false
	}
	return p != "" && p != "." && sourcePathAllowed(p) && !strings.ContainsAny(p, "\t") && utf8.ValidString(p)
}

type VerificationBranch struct {
	Name   string
	Commit string
	Target string
	Head   string
}

func (b VerificationBranch) checkTarget(ctx context.Context, repo string) error {
	ref, err := RunGit(ctx, repo, "symbolic-ref", "--quiet", "HEAD")
	if err != nil || b.Head == "" || b.Target == "" || strings.TrimSpace(ref) != "refs/heads/"+b.Target || ResolveGitHead(ctx, repo) != b.Head {
		return errors.New("target branch changed; verify again")
	}
	return nil
}

func (b *VerificationBranch) Assemble(ctx context.Context, repo, dir string, patches []ThreadPatch) error {
	if err := b.checkTarget(ctx, repo); err != nil {
		return err
	}
	if len(patches) == 0 || !strings.HasPrefix(b.Name, verificationPrefix) {
		return errors.New("invalid verification branch")
	}
	tmp, err := os.MkdirTemp("", "solir-integration-")
	if err != nil {
		return err
	}
	defer removeVerificationIndex(tmp)
	idx := verificationIndex{repo, filepath.Join(tmp, "index")}
	if _, err = idx.git(ctx, "", "read-tree", b.Head); err != nil {
		return err
	}
	for _, p := range patches {
		if _, err = idx.git(ctx, p.Diff, "apply", "--cached", "--whitespace=nowarn", "-"); err != nil {
			return fmt.Errorf("cannot integrate %v: %w", p.Paths, err)
		}
	}
	tree, err := idx.git(ctx, "", "write-tree")
	if err != nil {
		return err
	}
	tree = strings.TrimSpace(tree)
	if err = checkoutVerification(ctx, repo, dir, tree); err != nil {
		return err
	}
	sha, err := idx.git(ctx, "", "-c", "user.name=Solir", "-c", "user.email=solir@local", "commit-tree", tree, "-p", b.Head, "-m", "feat: integrate reviewed threads")
	if err != nil {
		return err
	}
	sha = strings.TrimSpace(sha)
	if _, err = idx.git(ctx, "", "update-ref", "refs/heads/"+b.Name, sha, b.Commit); err != nil {
		return err
	}
	b.Commit = sha
	return nil
}

func (b VerificationBranch) CheckRevision(ctx context.Context, repo string) error {
	if err := b.checkTarget(ctx, repo); err != nil {
		return err
	}
	if len(b.Commit) < minVerificationSHA || !strings.HasPrefix(b.Name, verificationPrefix) {
		return errors.New("missing verified commit")
	}
	sha, err := RunGit(ctx, repo, "rev-parse", "--verify", "refs/heads/"+b.Name)
	if err != nil || strings.TrimSpace(sha) != b.Commit {
		return errors.New("verification branch changed; verify again")
	}
	parents, err := RunGit(ctx, repo, "show", "-s", "--format=%P", b.Commit)
	if err != nil || strings.TrimSpace(parents) != b.Head {
		return errors.New("unexpected verification parent")
	}
	return nil
}

func (b VerificationBranch) CheckMerge(ctx context.Context, repo string) error {
	if err := b.CheckRevision(ctx, repo); err != nil {
		return err
	}
	return b.checkMergePaths(ctx, repo)
}

func (b VerificationBranch) Merge(ctx context.Context, repo string) error {
	if err := b.CheckMerge(ctx, repo); err != nil {
		return err
	}
	out, err := RunGit(ctx, repo, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", b.Commit)
	if err != nil {
		return wrapGitErr("merge verified branch", out, err)
	}
	if ResolveGitHead(ctx, repo) != b.Commit {
		return errors.New("target did not advance to verified commit")
	}
	return nil
}

func checkoutVerification(ctx context.Context, repo, dir, tree string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	return errors.Join(materializeHead(ctx, repo, tree, root), root.Close())
}

func removeVerificationIndex(dir string) {
	if err := os.RemoveAll(dir); err != nil {
		slog.Warn("remove verification index", "err", err)
	}
}

func (b VerificationBranch) checkMergePaths(ctx context.Context, repo string) error {
	raw, err := RunGit(ctx, repo, "diff", "--no-renames", "--name-only", "-z", b.Head, b.Commit, "--")
	if err != nil || raw == "" {
		return errors.New("verification has no changed files")
	}
	paths := strings.Split(strings.TrimSuffix(raw, "\x00"), "\x00")
	args := []string{"--literal-pathspecs", "status", "--porcelain", "--untracked-files=all", "--ignored=matching", "--"}
	status, err := RunGit(ctx, repo, append(args, paths...)...)
	if err != nil || status != "" {
		return errors.New("local edits overlap verified changes")
	}
	return nil
}

const verificationPrefix = "feature/solir-verify-"

func FindVerification(ctx context.Context, repo, name string) (VerificationBranch, error) {
	head := ResolveGitHead(ctx, repo)
	if head == "" {
		return VerificationBranch{}, errors.New("no committed baseline")
	}
	refs, err := RunGit(ctx, repo, "for-each-ref", "--format=%(refname:lstrip=2) %(objectname) %(parent)", "refs/heads/"+verificationPrefix+"*")
	if err != nil {
		return VerificationBranch{}, err
	}
	var match VerificationBranch
	for line := range strings.SplitSeq(refs, "\n") {
		fields := strings.Fields(line)
		if len(fields) != 3 || fields[2] != head {
			continue
		}
		if name != "" && name != fields[0] {
			continue
		}
		if match.Commit != "" {
			return VerificationBranch{}, errors.New("multiple candidates; specify /verify <branch>")
		}
		match = VerificationBranch{Name: fields[0], Commit: fields[1], Target: currentGitBranch(ctx, repo), Head: head}
	}
	if match.Commit == "" {
		return VerificationBranch{}, errors.New("no verification branch based on current HEAD")
	}
	return match, match.CheckRevision(ctx, repo)
}

func (b VerificationBranch) ReviewPatch(ctx context.Context, repo string) (ThreadPatch, error) {
	if err := b.CheckRevision(ctx, repo); err != nil {
		return ThreadPatch{}, err
	}
	dir, err := os.MkdirTemp("", "solir-review-index-")
	if err != nil {
		return ThreadPatch{}, err
	}
	defer removeVerificationIndex(dir)
	idx := verificationIndex{repo, filepath.Join(dir, "index")}
	if _, err = idx.git(ctx, "", "read-tree", b.Commit); err != nil {
		return ThreadPatch{}, err
	}
	return idx.patch(ctx, b.Head)
}

func (b VerificationBranch) Checkout(ctx context.Context, repo, dir string) error {
	if err := b.CheckRevision(ctx, repo); err != nil {
		return err
	}
	return checkoutVerification(ctx, repo, dir, b.Commit)
}
