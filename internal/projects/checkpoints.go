package projects

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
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
	if cleanDir == "" || !isGitRepo(ctx, cleanDir) {
		return "", "", false, nil
	}

	tmpDir, err := os.MkdirTemp("", "solir-git-cp-*")
	if err != nil {
		return "", "", false, fmt.Errorf("create temp checkpoint dir: %w", err)
	}
	defer func() {
		_ = os.RemoveAll(tmpDir)
	}()

	tmpIndex := filepath.Join(tmpDir, "index")
	if err := seedTempGitIndex(ctx, cleanDir, tmpIndex); err != nil {
		return "", "", false, err
	}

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

func seedTempGitIndex(ctx context.Context, repoDir, tmpIndexPath string) error {
	srcIndex, ok := resolveGitIndexPath(ctx, repoDir)
	if !ok {
		return nil
	}
	info, err := os.Stat(srcIndex)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("stat git index: %w", err)
	}
	if info.IsDir() || info.Size() == 0 {
		return nil
	}
	raw, err := os.ReadFile(srcIndex)
	if err != nil {
		return fmt.Errorf("read git index: %w", err)
	}
	if err := os.WriteFile(tmpIndexPath, raw, 0o600); err != nil {
		return fmt.Errorf("write temp git index: %w", err)
	}
	return nil
}

func resolveGitIndexPath(ctx context.Context, repoDir string) (string, bool) {
	out, err := RunGit(ctx, repoDir, "rev-parse", "--git-path", "index")
	if err != nil {
		return "", false
	}
	relOrAbs := strings.TrimSpace(out)
	if relOrAbs == "" {
		return "", false
	}
	if filepath.IsAbs(relOrAbs) {
		return filepath.Clean(relOrAbs), true
	}
	return filepath.Join(repoDir, relOrAbs), true
}

func writeCheckpointTree(ctx context.Context, repoDir, tmpIndexPath string) (string, error) {
	extraEnv := []string{"GIT_INDEX_FILE=" + tmpIndexPath}
	if out, err := runGitWithEnv(ctx, repoDir, extraEnv, "add", "-A"); err != nil {
		return "", wrapGitErr("git add -A", out, err)
	}
	treeOut, err := runGitWithEnv(ctx, repoDir, extraEnv, "write-tree")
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

func runGitWithEnv(ctx context.Context, dir string, overrides []string, args ...string) (string, error) {
	full := append([]string{"-C", dir}, args...)
	cmd := exec.CommandContext(ctx, "git", full...)
	cmd.Env = mergeEnvOverrides(os.Environ(), overrides)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func mergeEnvOverrides(base, overrides []string) []string {
	overrideKeys := make(map[string]struct{}, len(overrides))
	for _, kv := range overrides {
		if key, _, ok := strings.Cut(kv, "="); ok {
			overrideKeys[key] = struct{}{}
		}
	}
	merged := make([]string, 0, len(base)+len(overrides))
	for _, kv := range base {
		key, _, _ := strings.Cut(kv, "=")
		if _, replaced := overrideKeys[key]; replaced {
			continue
		}
		merged = append(merged, kv)
	}
	return append(merged, overrides...)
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
