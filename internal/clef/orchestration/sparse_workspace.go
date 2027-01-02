package orchestration

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	SparseVerifiedBranchPrefix = "sparse:"
	SparseVerifiedCheckLabel   = "Sparse workspace SHA-256 CAS"
	MaxSparseRepoListLimit     = 20
)

type SparseVerifiedBundle struct {
	ThreadIDs         []string
	BaseDigests       map[string]string
	Patches           []projects.ThreadPatch
	Files             []string
	Commit            string
	TargetLabel       string
	WorkspaceRevision string
}

func (b SparseVerifiedBundle) ToProto() *clefpb.VerifiedChange {
	return &clefpb.VerifiedChange{
		Branch:            SparseVerifiedBranchPrefix + strings.Join(b.ThreadIDs, ","),
		Commit:            b.Commit,
		TargetBranch:      b.TargetLabel,
		Files:             b.Files,
		Check:             SparseVerifiedCheckLabel,
		WorkspaceRevision: b.WorkspaceRevision,
	}
}

func SparseWorkerPromptSection(sourceDir string) string {
	if sourceDir == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("[Isolated sparse workspace]\n")
	b.WriteString("Your working directory is an isolated sparse workspace containing eligible top-level and non-repository files. Write all new or edited files using relative paths inside this working directory so Solir can review and atomically apply them.\n")
	fmt.Fprintf(&b, "Read-only reference project directory: %s\n", sourceDir)
	b.WriteString("Read nested repositories and large assets directly from the read-only reference directory; never attempt to modify files there.")
	if repos := projects.DetectChildGitRepos(sourceDir, MaxSparseRepoListLimit); len(repos) > 0 {
		fmt.Fprintf(&b, "\nNested Git repositories (read-only reference): %s", strings.Join(repos, ", "))
	}
	return b.String()
}

func nonGitWorkspaceLayoutSection(dir, summary, nestedPrefix string) string {
	var b strings.Builder
	b.WriteString("[Workspace layout]\n")
	b.WriteString(summary)
	if repos := projects.DetectChildGitRepos(dir, MaxSparseRepoListLimit); len(repos) > 0 {
		fmt.Fprintf(&b, "\n%s: %s", nestedPrefix, strings.Join(repos, ", "))
	}
	return b.String()
}

func NonGitCoordinatorWorkspaceSection(dir string) string {
	return nonGitWorkspaceLayoutSection(
		dir,
		"This project directory is not a Git repository. use_worktree=true is supported: Solir stages an isolated sparse workspace of eligible non-repository files and mounts the full project directory read-only for module inspection, followed by Diff Review and atomic SHA-256 compare-and-swap apply back to the project folder.",
		"Detected nested Git repositories (read-only from this parent workspace; open a sub-repository as its own project to edit inside it)",
	)
}

func NonGitDirectWorkspaceSection(dir string) string {
	return nonGitWorkspaceLayoutSection(
		dir,
		"This project directory is not a Git repository. Workers run directly in this selected directory; set use_worktree=true for edits or write commands and false for read-only tasks.",
		"Detected nested Git repositories (avoid mutating nested repositories unless explicitly requested)",
	)
}

func isSafeSparseSegment(id string) bool {
	if id == "" || id == "." || id == ".." {
		return false
	}
	return !strings.ContainsAny(id, `/\`) && !strings.ContainsRune(id, 0)
}

func ParseSparseVerifiedThreadIDs(branch string) ([]string, bool) {
	if !strings.HasPrefix(branch, SparseVerifiedBranchPrefix) {
		return nil, false
	}
	raw := strings.TrimPrefix(branch, SparseVerifiedBranchPrefix)
	if raw == "" {
		return nil, false
	}
	parts := strings.Split(raw, ",")
	seen := make(map[string]bool, len(parts))
	for _, id := range parts {
		if id == "" || seen[id] || !isSafeSparseSegment(id) {
			return nil, false
		}
		seen[id] = true
	}
	return parts, true
}

func SparseTargetLabel(repo string) string {
	base := filepath.Base(repo)
	if base == "" || base == "." || base == string(filepath.Separator) {
		return "workspace"
	}
	return base
}

func CollectSparseChildPatch(ctx context.Context, child *clefpb.Session) (projects.SparseBaselineInfo, projects.ThreadPatch, error) {
	baseInfo, isSparse, err := projects.ReadSparseBaseline(child.GetWorktreePath())
	if err != nil || !isSparse {
		return projects.SparseBaselineInfo{}, projects.ThreadPatch{}, errors.New("thread does not have a sparse workspace baseline")
	}
	if baseInfo.Commit != child.GetBaseCommit() || baseInfo.Revision != child.GetBaselineRevision() {
		return projects.SparseBaselineInfo{}, projects.ThreadPatch{}, errors.New("thread workspace baseline changed")
	}
	patch, err := projects.SnapshotThread(ctx, child.GetWorktreePath(), child.GetBaseCommit())
	if err != nil {
		return projects.SparseBaselineInfo{}, projects.ThreadPatch{}, err
	}
	return baseInfo, patch, nil
}

func writeSparseHashString(h io.Writer, value string) error {
	_, err := io.WriteString(h, value)
	return err
}

func CollectSparseVerifiedBundle(
	ctx context.Context,
	repo string,
	threadIDs []string,
	resolveChild func(string) (*clefpb.Session, error),
) (SparseVerifiedBundle, error) {
	if len(threadIDs) == 0 {
		return SparseVerifiedBundle{}, errors.New("no sparse threads to verify")
	}
	ids := slices.Clone(threadIDs)
	slices.Sort(ids)
	ids = slices.Compact(ids)
	bundle := SparseVerifiedBundle{
		ThreadIDs:   ids,
		BaseDigests: make(map[string]string),
		TargetLabel: SparseTargetLabel(repo),
	}
	owners := make(map[string]string)
	digest := sha256.New()
	if err := writeSparseHashString(digest, fmt.Sprintf("sparse-verified-v1\x00%q\x00", repo)); err != nil {
		return SparseVerifiedBundle{}, err
	}
	for _, tid := range ids {
		if err := appendSparseChildToBundle(ctx, tid, resolveChild, &bundle, owners, digest); err != nil {
			return SparseVerifiedBundle{}, err
		}
	}
	bundle.Commit = hex.EncodeToString(digest.Sum(nil))
	return bundle, nil
}

func appendSparseChildToBundle(
	ctx context.Context,
	tid string,
	resolveChild func(string) (*clefpb.Session, error),
	bundle *SparseVerifiedBundle,
	owners map[string]string,
	digest io.Writer,
) error {
	child, err := resolveChild(tid)
	if err != nil {
		return err
	}
	baseInfo, patch, err := CollectSparseChildPatch(ctx, child)
	if err != nil {
		return err
	}
	if bundle.WorkspaceRevision == "" {
		bundle.WorkspaceRevision = child.GetBaselineRevision()
	}
	for _, p := range patch.Paths {
		if owners[p] != "" {
			return fmt.Errorf("overlapping edits: %s", p)
		}
		owners[p] = tid
		if d, existed := baseInfo.FileDigests[p]; existed {
			bundle.BaseDigests[p] = d
		}
	}
	bundle.Patches = append(bundle.Patches, patch)
	bundle.Files = append(bundle.Files, patch.Paths...)
	return writeSparseHashString(digest, fmt.Sprintf("%q\x00%s\x00%s\x00%s\x00", tid, child.GetBaselineRevision(), child.GetBaseCommit(), patch.Diff))
}

func CollectSparseWaveThreadIDs(w Wake, isSparseChild func(string) bool) []string {
	var ids []string
	for _, s := range w.Summaries {
		if s.Status != sessionlog.RunDone || s.Error != "" || len(s.ChangedFiles) == 0 {
			continue
		}
		if isSparseChild(s.ThreadID) {
			ids = append(ids, s.ThreadID)
		}
	}
	return ids
}

func AuthorizeSparseMerge(sess *clefpb.Session, isMain bool, v *clefpb.VerifiedChange, requestedCommit string) ([]string, error) {
	if v == nil || v.GetCommit() == "" || requestedCommit != v.GetCommit() {
		return nil, errors.New("sparse merge denied")
	}
	threadIDs, ok := ParseSparseVerifiedThreadIDs(v.GetBranch())
	if !ok {
		return nil, errors.New("sparse merge denied")
	}
	if !isMain && (len(threadIDs) != 1 || threadIDs[0] != sess.GetId()) {
		return nil, errors.New("sparse merge denied")
	}
	return threadIDs, nil
}

func NonGitWorkspaceSection(dir string, direct bool) string {
	if direct {
		return NonGitDirectWorkspaceSection(dir)
	}
	return NonGitCoordinatorWorkspaceSection(dir)
}

func ValidateSparseChildMeta(child *clefpb.Session, projectID string, isMain, isLocal, busy bool) error {
	if child.GetProjectId() != projectID || isMain || !isLocal || child.GetWorktreeMode() != "worktree" {
		return errors.New("sparse merge requires local writable child threads")
	}
	if busy {
		return errors.New("finish the thread before merging")
	}
	return nil
}
