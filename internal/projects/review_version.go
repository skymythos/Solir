package projects

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const (
	modeFields            = 7
	maxCommitMessageBytes = 16384
)

type ReviewVersion struct {
	Revision string
	Status   GitStatusResult
	base     string
}

const maxReviewFiles = 4096
const maxReviewBytes = 64 << 20

var errReadOnlyReview = errors.New("review requires a complete, current local copy")

func ReadReviewVersion(ctx context.Context, dir, base string) (ReviewVersion, error) {
	ctx, cancel := reviewMetadataBudget.bind(ctx)
	defer cancel()
	if err := checkReviewRepo(ctx, dir, base); err != nil {
		return ReviewVersion{}, err
	}
	return readReviewState(ctx, dir, base)
}

func readReviewState(ctx context.Context, dir, base string) (ReviewVersion, error) {
	raw, err := reviewGit(ctx, dir, nil, "status", "--porcelain=v2", "--branch", "--untracked-files=all", "--no-renames", "-z")
	if err != nil {
		return ReviewVersion{}, err
	}
	status, err := parseBaselineStatus(raw)
	if err != nil {
		return ReviewVersion{}, err
	}
	if len(status.Files) > maxReviewFiles || !completeStatus(raw, len(status.Files)) || !localReviewBranch(dir, status.Branch) {
		return ReviewVersion{}, errReadOnlyReview
	}
	revision, err := reviewRevision(ctx, dir, base, raw, status.Files)
	if err != nil {
		return ReviewVersion{}, err
	}
	return ReviewVersion{Status: status, Revision: revision, base: base}, nil
}

func localReviewBranch(dir, branch string) bool {
	metadata := filepath.Join(dir, ".git")
	head, err := os.ReadFile(filepath.Join(metadata, "HEAD"))
	if err != nil || strings.TrimSpace(string(head)) != "ref: refs/heads/"+branch {
		return false
	}
	ref := filepath.Join(metadata, "refs", "heads", branch)
	if !pathWithinRoot(metadata, ref) {
		return false
	}
	info, err := os.Lstat(ref)
	if errors.Is(err, fs.ErrNotExist) {
		return true
	}
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	resolved, err := filepath.EvalSymlinks(ref)
	return err == nil && resolved == ref
}

func checkReviewRepo(ctx context.Context, dir, base string) error {
	if (len(base) != 40 && len(base) != 64) || strings.Trim(base, "0123456789abcdef") != "" {
		return errReadOnlyReview
	}
	metadata := filepath.Join(dir, ".git")
	if err := checkReviewMetadata(metadata); err != nil {
		return err
	}
	for _, name := range []string{"commondir", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "index.lock", "objects/info/alternates", "config.worktree"} {
		if _, err := os.Lstat(filepath.Join(metadata, name)); !errors.Is(err, fs.ErrNotExist) {
			return errReadOnlyReview
		}
	}
	paths, err := reviewGit(ctx, dir, nil, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir")
	if err != nil || paths != strings.Join([]string{dir, metadata, metadata, ""}, "\n") {
		return errReadOnlyReview
	}
	_, err = reviewGit(ctx, dir, nil, "merge-base", "--is-ancestor", base, "HEAD")
	return err
}

func checkReviewMetadata(dir string) error {
	for _, name := range []string{".", "config", "HEAD", "index", "objects", "refs", "refs/heads", "logs"} {
		path := filepath.Join(dir, name)
		info, err := os.Lstat(path)
		if errors.Is(err, fs.ErrNotExist) && name == "logs" {
			continue
		}
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return errReadOnlyReview
		}
	}
	return nil
}

func completeStatus(raw string, n int) bool {
	count := 0
	for entry := range strings.SplitSeq(raw, "\x00") {
		if entry == "" || strings.HasPrefix(entry, "# ") {
			continue
		}
		if strings.HasPrefix(entry, "1 ") && !regularModes(entry) {
			return false
		}
		count++
	}
	return count == n
}

func regularModes(entry string) bool {
	fields := strings.SplitN(entry, " ", modeFields)
	if len(fields) < modeFields {
		return false
	}
	for _, mode := range fields[3:6] {
		if mode != "000000" && mode != "100644" && mode != "100755" {
			return false
		}
	}
	return true
}

func reviewRevision(ctx context.Context, dir, base, raw string, files []GitFileStatus) (string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", err
	}
	defer func() { _ = root.Close() }()
	digest := sha256.New()
	if _, err := fmt.Fprintf(digest, "%q\x00%s\x00%s", dir, base, raw); err != nil {
		return "", err
	}
	remaining := int64(maxReviewBytes)
	for _, f := range files {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		if f.Path != strings.TrimSpace(f.Path) || !sourcePathAllowed(f.Path) {
			return "", errReadOnlyReview
		}
		size, err := digestChange(root, digest, f.Path, remaining)
		if err != nil {
			return "", err
		}
		remaining -= size
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

func digestChange(root *os.Root, digest hash.Hash, path string, limit int64) (int64, error) {
	info, err := root.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		_, err = fmt.Fprintf(digest, "deleted %q\x00", path)
		return 0, err
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return 0, errReadOnlyReview
	}
	return digestRegularFile(root, digest, path, info)
}

func digestRegularFile(root *os.Root, digest hash.Hash, path string, info fs.FileInfo) (int64, error) {
	abs := filepath.Join(root.Name(), path)
	if name, err := filepath.EvalSymlinks(abs); err != nil || name != abs {
		return 0, errReadOnlyReview
	}
	file, err := root.Open(path)
	if err != nil {
		return 0, err
	}
	defer func() { _ = file.Close() }()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return 0, errReadOnlyReview
	}
	if _, err := fmt.Fprintf(digest, "%q %d %d\x00", path, info.Mode(), info.Size()); err != nil {
		return 0, err
	}
	n, err := io.Copy(digest, io.LimitReader(file, info.Size()+1))
	if err != nil || n != info.Size() {
		return 0, errReadOnlyReview
	}
	return n, nil
}

func (v ReviewVersion) CheckPaths(paths []string, stage, includeUntracked bool) error {
	if len(paths) == 0 || len(paths) > len(v.Status.Files) {
		return errReadOnlyReview
	}
	choices := make(map[string]bool, len(v.Status.Files))
	for _, f := range v.Status.Files {
		if !stage {
			choices[f.Path] = f.StagedCode != ""
			continue
		}
		choices[f.Path] = f.UnstagedCode != "" && (!f.Untracked || includeUntracked)
	}
	for _, path := range paths {
		if !choices[path] {
			return errReadOnlyReview
		}
		delete(choices, path)
	}
	return nil
}

func (v ReviewVersion) checkCommit(message string, include []string) error {
	if message == "" || len(message) > maxCommitMessageBytes || strings.TrimSpace(message) != message || strings.ContainsRune(message, 0) {
		return errors.New("invalid commit message")
	}
	if len(include) == 0 && !slices.ContainsFunc(v.Status.Files, func(f GitFileStatus) bool { return f.StagedCode != "" }) {
		return errors.New("nothing staged")
	}
	if len(include) > 0 {
		if err := v.CheckPaths(include, true, true); err != nil {
			return err
		}
	}
	return nil
}

func (v ReviewVersion) Commit(ctx context.Context, dir, message string, include []string) (GitCommitResult, error) {
	if err := v.checkCommit(message, include); err != nil {
		return GitCommitResult{}, err
	}
	index := filepath.Join(dir, ".git", "index")
	lock := index + ".lock"
	if err := lockReviewIndex(index, lock); err != nil {
		return GitCommitResult{}, err
	}
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(lock)
		}
	}()
	if len(include) > 0 {
		args := append([]string{"--literal-pathspecs", "add", "--"}, include...)
		if _, err := runReviewIndex(ctx, dir, lock, args...); err != nil {
			return GitCommitResult{}, err
		}
	}
	current, err := readReviewState(ctx, dir, v.base)
	if err != nil || current.Revision != v.Revision {
		return GitCommitResult{}, errReadOnlyReview
	}
	out, err := runReviewIndex(ctx, dir, lock, "-c", "user.name=Solir", "-c", "user.email=solir@local", "commit", "--no-gpg-sign", "-m", message)
	if err != nil {
		return GitCommitResult{}, err
	}
	committed = true
	if err := os.Rename(lock, index); err != nil {
		return GitCommitResult{}, fmt.Errorf("commit created but the index could not be updated: %w", err)
	}
	return GitCommitResult{CommitSHA: ResolveGitHead(ctx, dir), Summary: firstNonEmptyLine(out)}, nil
}

func runReviewIndex(ctx context.Context, dir, lock string, args ...string) (string, error) {
	cmd := gitCommand(ctx, dir, args...)
	cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+lock, "GIT_ALLOW_PROTOCOL=", "GIT_NO_LAZY_FETCH=1")
	out, err := cmd.CombinedOutput()
	return string(out), wrapGitErr("commit reviewed files", string(out), err)
}

func lockReviewIndex(index, lock string) error {
	src, err := os.Open(index)
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()
	dst, err := os.OpenFile(lock, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(dst, src)
	if err := errors.Join(copyErr, dst.Close()); err != nil {
		return errors.Join(err, os.Remove(lock))
	}
	return nil
}
