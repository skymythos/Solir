package clef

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
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	sparseVerifiedBranchPrefix = "sparse:"
	sparseVerifiedCheckLabel   = "Sparse workspace SHA-256 CAS"
	maxSparseRepoListLimit     = 20
)

type sparseVerifiedBundle struct {
	threadIDs         []string
	baseDigests       map[string]string
	patches           []projects.ThreadPatch
	files             []string
	commit            string
	targetLabel       string
	workspaceRevision string
}

func (b sparseVerifiedBundle) toProto() *clefpb.VerifiedChange {
	return &clefpb.VerifiedChange{
		Branch:            sparseVerifiedBranchPrefix + strings.Join(b.threadIDs, ","),
		Commit:            b.commit,
		TargetBranch:      b.targetLabel,
		Files:             b.files,
		Check:             sparseVerifiedCheckLabel,
		WorkspaceRevision: b.workspaceRevision,
	}
}

func (g *Gateway) canStageProjectWorkspace(projectID string) bool {
	proj := g.projectSnapshot(projectID)
	if proj == nil || proj.GetArchived() || !localReviewEnv(proj.GetExecutionEnv()) {
		return false
	}
	return strings.TrimSpace(proj.GetDir()) != "" && g.sshHostForProject(projectID) == ""
}

func (g *Gateway) sparseReferenceSourceDir(sessionID string, readOnly bool) string {
	if readOnly {
		return ""
	}
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || sess.GetArchived() || sess.GetWorktreeMode() != "worktree" || sess.GetWorktreePath() == "" {
		return ""
	}
	if g.isProjectMainChatSession(sess) {
		return ""
	}
	if _, isSparse, err := projects.ReadSparseBaseline(sess.GetWorktreePath()); err != nil || !isSparse {
		return ""
	}
	_, repo, err := g.resolveLocalProjectDir(sess.GetProjectId())
	if err != nil || workspaceRootsOverlap(sess.GetWorktreePath(), repo) {
		return ""
	}
	if sandbox.ValidateGrantPath(repo, g.cfg.UserHome) != nil {
		return ""
	}
	return repo
}

func sparseWorkerPromptSection(sourceDir string) string {
	if sourceDir == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("[Isolated sparse workspace]\n")
	b.WriteString("Your working directory is an isolated sparse workspace containing eligible top-level and non-repository files. Write all new or edited files using relative paths inside this working directory so Solir can review and atomically apply them.\n")
	fmt.Fprintf(&b, "Read-only reference project directory: %s\n", sourceDir)
	b.WriteString("Read nested repositories and large assets directly from the read-only reference directory; never attempt to modify files there.")
	if repos := projects.DetectChildGitRepos(sourceDir, maxSparseRepoListLimit); len(repos) > 0 {
		fmt.Fprintf(&b, "\nNested Git repositories (read-only reference): %s", strings.Join(repos, ", "))
	}
	return b.String()
}

func (g *Gateway) nonGitCoordinatorWorkspaceSection(projectID string) string {
	proj := g.projectSnapshot(projectID)
	if proj == nil || proj.GetIsGitRepo() || !g.canStageProjectWorkspace(projectID) {
		return ""
	}
	var b strings.Builder
	b.WriteString("[Workspace layout]\n")
	b.WriteString("This project directory is not a Git repository. use_worktree=true is supported: Solir stages an isolated sparse workspace of eligible non-repository files and mounts the full project directory read-only for module inspection, followed by Diff Review and atomic SHA-256 compare-and-swap apply back to the project folder.")
	if repos := projects.DetectChildGitRepos(proj.GetDir(), maxSparseRepoListLimit); len(repos) > 0 {
		fmt.Fprintf(&b, "\nDetected nested Git repositories (read-only from this parent workspace; open a sub-repository as its own project to edit inside it): %s", strings.Join(repos, ", "))
	}
	return b.String()
}

func parseSparseVerifiedThreadIDs(branch string) ([]string, bool) {
	if !strings.HasPrefix(branch, sparseVerifiedBranchPrefix) {
		return nil, false
	}
	raw := strings.TrimPrefix(branch, sparseVerifiedBranchPrefix)
	if raw == "" {
		return nil, false
	}
	parts := strings.Split(raw, ",")
	seen := make(map[string]bool, len(parts))
	for _, id := range parts {
		if id == "" || seen[id] || !isSingleSafeSegment(id) {
			return nil, false
		}
		seen[id] = true
	}
	return parts, true
}

func sparseTargetLabel(repo string) string {
	base := filepath.Base(repo)
	if base == "" || base == "." || base == string(filepath.Separator) {
		return "workspace"
	}
	return base
}

func (g *Gateway) isNonGitProject(projectID string) bool {
	proj := g.projectSnapshot(projectID)
	return proj != nil && !proj.GetIsGitRepo()
}

func (g *Gateway) isSparseVerifiedMerge(sess *clefpb.Session, v *clefpb.VerifiedChange) bool {
	return v != nil && strings.HasPrefix(v.GetBranch(), sparseVerifiedBranchPrefix) && g.isNonGitProject(sess.GetProjectId())
}

func (g *Gateway) validateSparseChildSession(projectID, tid string) (*clefpb.Session, error) {
	child, err := g.activeSession(tid)
	if err != nil {
		return nil, err
	}
	if child.GetProjectId() != projectID || g.isProjectMainChatSession(child) || !g.localProjectThread(child) || child.GetWorktreeMode() != "worktree" {
		return nil, errors.New("sparse merge requires local writable child threads")
	}
	if g.threadBusy(tid) {
		return nil, errors.New("finish the thread before merging")
	}
	if err := g.validateWorkspaceLocation(child); err != nil {
		return nil, err
	}
	return child, nil
}

func (g *Gateway) collectSparseChildPatch(ctx context.Context, projectID, tid string) (*clefpb.Session, projects.SparseBaselineInfo, projects.ThreadPatch, error) {
	child, err := g.validateSparseChildSession(projectID, tid)
	if err != nil {
		return nil, projects.SparseBaselineInfo{}, projects.ThreadPatch{}, err
	}
	baseInfo, isSparse, err := projects.ReadSparseBaseline(child.GetWorktreePath())
	if err != nil || !isSparse {
		return nil, projects.SparseBaselineInfo{}, projects.ThreadPatch{}, errors.New("thread does not have a sparse workspace baseline")
	}
	if baseInfo.Commit != child.GetBaseCommit() || baseInfo.Revision != child.GetBaselineRevision() {
		return nil, projects.SparseBaselineInfo{}, projects.ThreadPatch{}, errors.New("thread workspace baseline changed")
	}
	patch, err := projects.SnapshotThread(ctx, child.GetWorktreePath(), child.GetBaseCommit())
	if err != nil {
		return nil, projects.SparseBaselineInfo{}, projects.ThreadPatch{}, err
	}
	return child, baseInfo, patch, nil
}

func writeSparseHashString(h io.Writer, value string) error {
	_, err := io.WriteString(h, value)
	return err
}

func (g *Gateway) collectSparseVerifiedBundle(ctx context.Context, projectID, repo string, threadIDs []string) (sparseVerifiedBundle, error) {
	proj := g.projectSnapshot(projectID)
	if proj == nil || proj.GetIsGitRepo() {
		return sparseVerifiedBundle{}, errors.New("sparse verification requires a non-Git project")
	}
	if len(threadIDs) == 0 {
		return sparseVerifiedBundle{}, errors.New("no sparse threads to verify")
	}
	ids := slices.Clone(threadIDs)
	slices.Sort(ids)
	ids = slices.Compact(ids)
	bundle := sparseVerifiedBundle{
		threadIDs:   ids,
		baseDigests: make(map[string]string),
		targetLabel: sparseTargetLabel(repo),
	}
	owners := make(map[string]string)
	digest := sha256.New()
	if err := writeSparseHashString(digest, fmt.Sprintf("sparse-verified-v1\x00%q\x00", repo)); err != nil {
		return sparseVerifiedBundle{}, err
	}
	for _, tid := range ids {
		child, baseInfo, patch, err := g.collectSparseChildPatch(ctx, projectID, tid)
		if err != nil {
			return sparseVerifiedBundle{}, err
		}
		if bundle.workspaceRevision == "" {
			bundle.workspaceRevision = child.GetBaselineRevision()
		}
		for _, p := range patch.Paths {
			if owners[p] != "" {
				return sparseVerifiedBundle{}, fmt.Errorf("overlapping edits: %s", p)
			}
			owners[p] = tid
			if d, existed := baseInfo.FileDigests[p]; existed {
				bundle.baseDigests[p] = d
			}
		}
		bundle.patches = append(bundle.patches, patch)
		bundle.files = append(bundle.files, patch.Paths...)
		if err := writeSparseHashString(digest, fmt.Sprintf("%q\x00%s\x00%s\x00%s\x00", tid, child.GetBaselineRevision(), child.GetBaseCommit(), patch.Diff)); err != nil {
			return sparseVerifiedBundle{}, err
		}
	}
	bundle.commit = hex.EncodeToString(digest.Sum(nil))
	return bundle, nil
}

func (g *Gateway) collectSparseWaveThreadIDs(w orchestration.Wake) []string {
	var ids []string
	for _, s := range w.Summaries {
		if s.Status != sessionlog.RunDone || s.Error != "" || len(s.ChangedFiles) == 0 {
			continue
		}
		if g.isSparseWritableChild(s.ThreadID) {
			ids = append(ids, s.ThreadID)
		}
	}
	return ids
}

func (g *Gateway) isSparseWritableChild(sessionID string) bool {
	child := g.sessionSnapshot(sessionID)
	if child == nil || child.GetWorktreeMode() != "worktree" || child.GetWorktreePath() == "" {
		return false
	}
	_, isSparse, err := projects.ReadSparseBaseline(child.GetWorktreePath())
	return err == nil && isSparse
}

func (g *Gateway) stageSparseWaveVerifiedChange(ctx context.Context, parent *clefpb.Session, w orchestration.Wake) {
	if parent == nil || !g.isNonGitProject(w.ProjectID) {
		return
	}
	ids := g.collectSparseWaveThreadIDs(w)
	if len(ids) == 0 {
		return
	}
	_, repo, err := g.resolveLocalProjectDir(w.ProjectID)
	if err != nil {
		return
	}
	bundle, err := g.collectSparseVerifiedBundle(ctx, w.ProjectID, repo, ids)
	if err != nil {
		g.publishSystemNotice(parent.GetId(), "sparse-verify-"+w.WaveID, "Sparse workspace staging skipped: "+err.Error(), true)
		return
	}
	g.updateVerifiedChange(parent.GetId(), bundle.toProto())
	for _, tid := range bundle.threadIDs {
		g.refreshSparseThreadVerifiedChange(ctx, tid)
	}
}

func (g *Gateway) refreshSparseThreadVerifiedChange(ctx context.Context, sessionID string) {
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || sess.GetArchived() || sess.GetWorktreeMode() != "worktree" || sess.GetWorktreePath() == "" || g.isProjectMainChatSession(sess) {
		return
	}
	proj := g.projectSnapshot(sess.GetProjectId())
	if proj == nil || proj.GetIsGitRepo() {
		return
	}
	if _, isSparse, err := projects.ReadSparseBaseline(sess.GetWorktreePath()); err != nil || !isSparse {
		return
	}
	_, repo, err := g.resolveLocalProjectDir(sess.GetProjectId())
	if err != nil {
		return
	}
	bundle, err := g.collectSparseVerifiedBundle(ctx, sess.GetProjectId(), repo, []string{sessionID})
	if err != nil {
		g.updateVerifiedChange(sessionID, nil)
	} else {
		g.updateVerifiedChange(sessionID, bundle.toProto())
	}
	g.reconcileSparseParentVerifiedChange(ctx, sess.GetParentSessionId(), repo, sessionID)
}

func (g *Gateway) reconcileSparseParentVerifiedChange(ctx context.Context, parentID, repo, childID string) {
	parent := g.sessionSnapshot(parentID)
	if parent == nil {
		return
	}
	vc := parent.GetVerifiedChange()
	if vc == nil {
		return
	}
	threadIDs, ok := parseSparseVerifiedThreadIDs(vc.GetBranch())
	if !ok || !slices.Contains(threadIDs, childID) {
		return
	}
	bundle, err := g.collectSparseVerifiedBundle(ctx, parent.GetProjectId(), repo, threadIDs)
	if err != nil || bundle.commit != vc.GetCommit() {
		g.updateVerifiedChange(parentID, nil)
	}
}

func (g *Gateway) advanceSessionSparseBaseline(ctx context.Context, child *clefpb.Session, repo string, appliedPaths []string) {
	rev, commit, err := projects.AdvanceSparseBaseline(ctx, child.GetWorktreePath(), repo, appliedPaths)
	if err != nil {
		g.publishSystemNotice(child.GetId(), "sparse-advance-"+child.GetBaseCommit(), "Sparse baseline update failed: "+err.Error(), true)
		return
	}
	g.stateMu.Lock()
	current := g.sessionsMeta[child.GetId()]
	if current == nil {
		g.stateMu.Unlock()
		return
	}
	next := proto.CloneOf(current)
	next.BaselineRevision = rev
	next.BaseCommit = commit
	next.VerifiedChange = nil
	next.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[child.GetId()] = next
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, next.GetId(), next)
}

func sparseMergeDeniedErr() error {
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, Reason: "WORKSPACE_PROTECTED", I18NKey: "err.unsupported_op", Detail: "current verified commit required"}
}

func (g *Gateway) authorizeSparseMerge(sess *clefpb.Session, v *clefpb.VerifiedChange, requestedCommit string) ([]string, error) {
	if requestedCommit == "" || requestedCommit != v.GetCommit() || !g.localProjectThread(sess) {
		return nil, sparseMergeDeniedErr()
	}
	isMain := g.isProjectMainChatSession(sess)
	if !isMain && sess.GetWorktreeMode() != "worktree" {
		return nil, sparseMergeDeniedErr()
	}
	threadIDs, ok := parseSparseVerifiedThreadIDs(v.GetBranch())
	if !ok {
		return nil, sparseMergeDeniedErr()
	}
	if !isMain && (len(threadIDs) != 1 || threadIDs[0] != sess.GetId()) {
		return nil, sparseMergeDeniedErr()
	}
	return threadIDs, nil
}

func (g *Gateway) finishSparseMerge(ctx context.Context, sess *clefpb.Session, v *clefpb.VerifiedChange, repo string, bundle sparseVerifiedBundle) {
	for idx, tid := range bundle.threadIDs {
		if child := g.sessionSnapshot(tid); child != nil {
			g.advanceSessionSparseBaseline(ctx, child, repo, bundle.patches[idx].Paths)
		}
		g.updateVerifiedChange(tid, nil)
	}
	g.updateVerifiedChange(sess.GetId(), nil)
	mainID := g.projectMainSessionID(sess.GetProjectId())
	if mainID != "" && mainID != sess.GetId() && g.sessionSnapshot(mainID).GetVerifiedChange().GetCommit() == v.GetCommit() {
		g.updateVerifiedChange(mainID, nil)
	}
	g.publishSystemNotice(sess.GetId(), "merged-"+v.GetCommit(), v.GetCommit()[:10]+" -> "+v.GetTargetBranch()+"\n"+strings.Join(v.GetFiles(), "\n"), false)
}

func (g *Gateway) mergeSparseVerifiedChange(ctx context.Context, sess *clefpb.Session, v *clefpb.VerifiedChange, requestedCommit string) (proto.Message, error) {
	threadIDs, err := g.authorizeSparseMerge(sess, v, requestedCommit)
	if err != nil {
		return nil, err
	}
	_, repo, err := g.resolveLocalProjectDir(sess.GetProjectId())
	if err != nil {
		return nil, err
	}
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	bundle, err := g.collectSparseVerifiedBundle(ctx, sess.GetProjectId(), repo, threadIDs)
	if err != nil {
		return nil, err
	}
	if bundle.commit != v.GetCommit() {
		return nil, errors.New("thread edits changed; review the diff again")
	}
	if err := projects.ApplySparsePatchesCAS(ctx, repo, bundle.baseDigests, bundle.patches); err != nil {
		return nil, err
	}
	g.finishSparseMerge(ctx, sess, v, repo, bundle)
	return &clefpb.MergeSessionResponse{SessionId: sess.GetId(), Merged: true, TargetBranch: v.GetTargetBranch()}, nil
}
