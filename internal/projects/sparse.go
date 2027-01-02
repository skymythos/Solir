package projects

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/projects/internal/sparse"
)

type SparseBaselineInfo = sparse.BaselineInfo

func inspectSparseDirectoryBaseline(ctx context.Context, dir string) (WorkspaceBaseline, error) {
	scan, err := sparse.InspectDirectory(ctx, dir, sourcePathAllowed)
	if err != nil {
		return WorkspaceBaseline{}, err
	}
	return WorkspaceBaseline{
		Status:      GitStatusResult{IsGitRepo: false, Branch: scan.Branch},
		Revision:    scan.Revision,
		Sparse:      true,
		FileDigests: scan.FileDigests,
		tracked:     scan.Tracked,
	}, nil
}

func copySparseBaselineFiles(ctx context.Context, dir string, target *os.Root, paths []string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	for _, name := range paths {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := readSource(root, name, nil, target); err != nil {
			return err
		}
	}
	return nil
}

func (b WorkspaceBaseline) materializeAndCommitSparse(
	ctx context.Context,
	dir, dest string,
	target *os.Root,
	mode, branch string,
	selected []string,
) (string, error) {
	if mode != "head" && mode != "current" {
		return "", errors.New("choose a workspace baseline before editing")
	}
	if len(selected) > 0 {
		return "", errors.New("sparse baseline includes eligible files automatically")
	}
	if err := copySparseBaselineFiles(ctx, dir, target, b.tracked); err != nil {
		return "", err
	}
	return verifyAndWriteMaterializedBaseline(
		ctx,
		dir,
		dest,
		branch,
		target,
		func(next WorkspaceBaseline) bool { return next.Sparse && b.Revision == next.Revision },
		func(sha string) baselineRecord {
			return baselineRecord{
				Source:      b.Status,
				Revision:    b.Revision,
				IndexSHA256: hex.EncodeToString(b.indexDigest[:]),
				Mode:        mode,
				Branch:      branch,
				Commit:      sha,
				Sparse:      true,
				FileDigests: b.FileDigests,
			}
		},
	)
}

func readBaselineRecord(worktreeDir string) (baselineRecord, error) {
	name := filepath.Join(worktreeDir, ".git", "solir-baseline.json")
	info, err := os.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return baselineRecord{}, errors.New("missing workspace baseline")
	}
	data, err := os.ReadFile(name)
	if err != nil {
		return baselineRecord{}, err
	}
	var record baselineRecord
	if err := json.Unmarshal(data, &record); err != nil {
		return baselineRecord{}, err
	}
	return record, nil
}

func ReadSparseBaseline(worktreeDir string) (SparseBaselineInfo, bool, error) {
	record, err := readBaselineRecord(worktreeDir)
	if err != nil {
		return SparseBaselineInfo{}, false, err
	}
	if !record.Sparse {
		return SparseBaselineInfo{}, false, nil
	}
	return SparseBaselineInfo{
		Revision:    record.Revision,
		Branch:      record.Branch,
		Commit:      record.Commit,
		FileDigests: record.FileDigests,
	}, true, nil
}

func DetectChildGitRepos(dir string, limit int) []string {
	return sparse.DetectChildGitRepos(dir, limit)
}

func applyPatchInDir(ctx context.Context, dir, diff string) error {
	cmd := gitCommand(ctx, dir, "apply", "--whitespace=nowarn", "-")
	cmd.Stdin = strings.NewReader(diff)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return wrapGitErr("apply sparse patch", string(out), err)
	}
	return nil
}

func ApplySparsePatchesCAS(ctx context.Context, projectDir string, baseDigests map[string]string, patches []ThreadPatch) error {
	rootDir, err := SourceRoot(ctx, projectDir)
	if err != nil || rootDir != projectDir {
		return errors.New("project root changed; reopen the project")
	}
	inputs := make([]sparse.PatchInput, 0, len(patches))
	for _, p := range patches {
		inputs = append(inputs, sparse.PatchInput{Paths: p.Paths, Diff: p.Diff})
	}
	return sparse.ApplyPatchesCAS(ctx, projectDir, baseDigests, inputs, sparse.ApplyCallbacks{
		ReviewablePath: reviewablePath,
		ReadSource: func(root *os.Root, name string, dest *os.Root) error {
			return readSource(root, name, nil, dest)
		},
		CommitBaseline: commitPrivateBaseline,
		ApplyPatch:     applyPatchInDir,
		RemoveTemp:     removeVerificationIndex,
	})
}

func commitSparseAdvance(ctx context.Context, worktreeDir string) (string, error) {
	commands := [][]string{
		{"-c", "core.autocrlf=false", "add", "-A", "--", "."},
		{"-c", "user.name=Solir", "-c", "user.email=solir@local", "commit", "--no-gpg-sign", "--allow-empty", "--quiet", "-m", "chore: advance sparse workspace baseline"},
	}
	for _, args := range commands {
		if out, err := RunGit(ctx, worktreeDir, args...); err != nil {
			return "", wrapGitErr("advance sparse baseline", out, err)
		}
	}
	sha := ResolveGitHead(ctx, worktreeDir)
	if sha == "" {
		return "", errors.New("missing updated sparse baseline commit")
	}
	return sha, nil
}

func AdvanceSparseBaseline(ctx context.Context, worktreeDir, projectDir string, appliedPaths []string) (string, string, error) {
	record, err := readBaselineRecord(worktreeDir)
	if err != nil {
		return "", "", err
	}
	if !record.Sparse {
		return "", "", errors.New("not a sparse workspace baseline")
	}
	if record.FileDigests == nil {
		record.FileDigests = make(map[string]string)
	}
	if err := sparse.RefreshDigests(projectDir, record.FileDigests, appliedPaths); err != nil {
		return "", "", err
	}
	record.Revision = sparse.ComputeRevision(projectDir, record.FileDigests)
	sha, err := commitSparseAdvance(ctx, worktreeDir)
	if err != nil {
		return "", "", err
	}
	record.Commit = sha
	data, err := json.Marshal(record)
	if err != nil {
		return "", "", err
	}
	if err := os.WriteFile(filepath.Join(worktreeDir, ".git", "solir-baseline.json"), data, 0600); err != nil {
		return "", "", err
	}
	return record.Revision, sha, nil
}

func IsInsideGitWorkTree(ctx context.Context, dir string) bool {
	cleanDir := strings.TrimSpace(dir)
	if cleanDir == "" {
		return false
	}
	return isGitRepo(ctx, cleanDir)
}

func ResolveTurnSnapshotRepo(ctx context.Context, solirHome, workDir string) string {
	cleanDir := strings.TrimSpace(workDir)
	if cleanDir == "" || isGitRepo(ctx, cleanDir) {
		return cleanDir
	}
	shadowDir, err := sparse.ShadowRepoPath(solirHome, cleanDir)
	if err == nil && isGitRepo(ctx, shadowDir) {
		return shadowDir
	}
	return cleanDir
}

func ensureSparseShadowRepo(ctx context.Context, solirHome, resolvedWorkDir string) (string, error) {
	shadowDir, err := sparse.ShadowRepoPath(solirHome, resolvedWorkDir)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(shadowDir, 0700); err != nil {
		return "", err
	}
	if isGitRepo(ctx, shadowDir) {
		return shadowDir, nil
	}
	if out, err := RunGit(ctx, shadowDir, "init", "--quiet"); err != nil {
		return "", wrapGitErr("git init sparse shadow repo", out, err)
	}
	return shadowDir, nil
}

func importSparseCheckpointRef(ctx context.Context, shadowDir, resolvedWorkDir, refName string, paths []string) error {
	cmd := gitCommand(ctx, shadowDir, "fast-import", "--quiet")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return err
	}
	writeErr := sparse.WriteFastImportStream(ctx, stdin, resolvedWorkDir, refName, gitCheckpointMessage, paths)
	closeErr := stdin.Close()
	waitErr := cmd.Wait()
	if writeErr != nil {
		return errors.Join(writeErr, closeErr, waitErr)
	}
	if closeErr != nil {
		return errors.Join(closeErr, waitErr)
	}
	return wrapGitErr("git fast-import sparse checkpoint", stderr.String(), waitErr)
}

func CreateWorkspaceCheckpoint(ctx context.Context, solirHome, dir, sessionID, runID string) (string, string, bool, error) {
	cleanDir := strings.TrimSpace(dir)
	if cleanDir == "" {
		return "", "", false, nil
	}
	if isGitRepo(ctx, cleanDir) {
		return CreateGitCheckpoint(ctx, cleanDir, sessionID, runID)
	}
	if strings.TrimSpace(solirHome) == "" {
		return "", "", false, nil
	}
	resolved, err := filepath.EvalSymlinks(cleanDir)
	if err != nil {
		return "", "", false, nil
	}
	baseline, err := inspectSparseDirectoryBaseline(ctx, resolved)
	if err != nil {
		return "", "", false, err
	}
	shadowDir, err := ensureSparseShadowRepo(ctx, solirHome, resolved)
	if err != nil {
		return "", "", false, err
	}
	refName := buildCheckpointRefName(sessionID, runID)
	if err := importSparseCheckpointRef(ctx, shadowDir, resolved, refName, baseline.tracked); err != nil {
		return "", "", false, err
	}
	treeOut, err := RunGit(ctx, shadowDir, "rev-parse", "--verify", refName+"^{tree}")
	if err != nil {
		return "", "", false, wrapGitErr("git rev-parse sparse checkpoint tree", treeOut, err)
	}
	treeSHA := strings.TrimSpace(treeOut)
	if !IsValidGitHexSHA(treeSHA) {
		return "", "", false, fmt.Errorf("unexpected sparse checkpoint tree sha %q", treeSHA)
	}
	return treeSHA, refName, true, nil
}
