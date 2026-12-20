package projects

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	gitCheckpointAuthorName  = "Solir"
	gitCheckpointAuthorEmail = "solir@local"
	gitCheckpointRefPrefix   = "refs/solir/checkpoints"
	gitCheckpointMessage     = "solir checkpoint"
)

func CreateGitCheckpoint(ctx context.Context, dir, sessionID, runID string) (string, string, bool, error) {
	cleanDir := strings.TrimSpace(dir)
	if cleanDir == "" {
		return "", "", false, nil
	}
	root, err := gitCommand(ctx, cleanDir, "rev-parse", "--show-toplevel").Output()
	if err != nil {
		return "", "", false, nil
	}
	cleanDir = strings.TrimSuffix(string(root), "\n")
	tmpDir, err := os.MkdirTemp("", "solir-git-cp-*")
	if err != nil {
		return "", "", false, fmt.Errorf("create temp checkpoint dir: %w", err)
	}
	defer func() {
		_ = os.RemoveAll(tmpDir)
	}()

	tmpIndex := filepath.Join(tmpDir, "index")
	treeSHA, err := writeCheckpointTree(ctx, cleanDir, tmpIndex)
	if err != nil {
		return "", "", false, err
	}

	commitSHA, err := commitCheckpointTree(ctx, cleanDir, treeSHA)
	if err != nil {
		return "", "", false, err
	}

	refName := buildCheckpointRefName(sessionID, runID)
	if out, refErr := RunGit(ctx, cleanDir, "update-ref", refName, commitSHA); refErr != nil {
		return "", "", false, wrapGitErr("git update-ref", out, refErr)
	}
	return treeSHA, refName, true, nil
}

func RestoreGitCheckpoint(ctx context.Context, dir, treeSHA string) (int, error) {
	cleanDir, err := requireGitRepoDir(ctx, dir)
	if err != nil {
		return 0, err
	}
	cleanSHA := strings.TrimSpace(treeSHA)
	if !isValidGitHexSHA(cleanSHA) {
		return 0, fmt.Errorf("invalid git checkpoint tree sha %q", treeSHA)
	}
	if out, verifyErr := RunGit(ctx, cleanDir, "rev-parse", "--verify", "--quiet", cleanSHA+"^{tree}"); verifyErr != nil {
		return 0, wrapGitErr("git rev-parse checkpoint tree", out, verifyErr)
	}

	diffOut, diffErr := RunGit(ctx, cleanDir, "-c", "core.quotepath=false", "diff", "--name-only", cleanSHA)
	if diffErr != nil {
		return 0, wrapGitErr("git diff checkpoint", diffOut, diffErr)
	}
	changed := make(map[string]struct{})
	addLinesToSet(changed, diffOut)

	if out, readErr := RunGit(ctx, cleanDir, "read-tree", "--reset", "-u", cleanSHA); readErr != nil {
		return 0, wrapGitErr("git read-tree --reset -u", out, readErr)
	}

	othersOut, othersErr := RunGit(ctx, cleanDir, "-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard")
	if othersErr != nil {
		return 0, wrapGitErr("git ls-files --others", othersOut, othersErr)
	}
	addLinesToSet(changed, othersOut)

	if out, cleanErr := RunGit(ctx, cleanDir, "clean", "-fd"); cleanErr != nil {
		return 0, wrapGitErr("git clean -fd", out, cleanErr)
	}
	return len(changed), nil
}

func writeCheckpointTree(ctx context.Context, repoDir, tmpIndexPath string) (string, error) {
	tracked, err := gitCommand(ctx, repoDir, "ls-files", "--stage", "-z").Output()
	if err != nil {
		return "", fmt.Errorf("read tracked files: %w", err)
	}
	run := func(input []byte, args ...string) (string, error) {
		cmd := gitCommand(ctx, repoDir, args...)
		cmd.Env = append(cmd.Environ(), "GIT_INDEX_FILE="+tmpIndexPath)
		cmd.Stdin = bytes.NewReader(input)
		out, err := cmd.CombinedOutput()
		return string(out), err
	}
	if out, err := run(tracked, "update-index", "-z", "--index-info"); err != nil {
		return "", wrapGitErr("git update-index", out, err)
	}
	if out, err := run(nil, "add", "-A"); err != nil {
		return "", wrapGitErr("git add -A", out, err)
	}
	treeOut, err := run(nil, "write-tree")
	if err != nil {
		return "", wrapGitErr("git write-tree", treeOut, err)
	}
	treeSHA := strings.TrimSpace(treeOut)
	if !isValidGitHexSHA(treeSHA) {
		return "", fmt.Errorf("unexpected git write-tree output %q", treeSHA)
	}
	return treeSHA, nil
}

func commitCheckpointTree(ctx context.Context, repoDir, treeSHA string) (string, error) {
	out, err := RunGit(
		ctx,
		repoDir,
		"-c", "user.name="+gitCheckpointAuthorName,
		"-c", "user.email="+gitCheckpointAuthorEmail,
		"commit-tree", treeSHA,
		"-m", gitCheckpointMessage,
	)
	if err != nil {
		return "", wrapGitErr("git commit-tree", out, err)
	}
	commitSHA := strings.TrimSpace(out)
	if !isValidGitHexSHA(commitSHA) {
		return "", fmt.Errorf("unexpected git commit-tree output %q", commitSHA)
	}
	return commitSHA, nil
}

func buildCheckpointRefName(sessionID, runID string) string {
	safeSession := sanitizeGitRefSegment(sessionID, "session")
	safeRun := sanitizeGitRefSegment(runID, "run")
	return gitCheckpointRefPrefix + "/" + safeSession + "/" + safeRun
}

func sanitizeGitRefSegment(raw, fallback string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if isGitRefSafeRune(r) {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	cleaned := strings.Trim(b.String(), "_-")
	if cleaned == "" {
		return fallback
	}
	return cleaned
}

func isGitRefSafeRune(r rune) bool {
	if r >= 'a' && r <= 'z' {
		return true
	}
	if r >= 'A' && r <= 'Z' {
		return true
	}
	if r >= '0' && r <= '9' {
		return true
	}
	return r == '-' || r == '_'
}

func isValidGitHexSHA(raw string) bool {
	if len(raw) != 40 && len(raw) != 64 {
		return false
	}
	for _, r := range raw {
		if !isHexRune(r) {
			return false
		}
	}
	return true
}

func isHexRune(r rune) bool {
	if r >= '0' && r <= '9' {
		return true
	}
	if r >= 'a' && r <= 'f' {
		return true
	}
	return r >= 'A' && r <= 'F'
}

func addLinesToSet(dst map[string]struct{}, raw string) {
	for _, line := range parseNonEmptyLines(raw) {
		dst[line] = struct{}{}
	}
}
