package clef

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const sparseVerifiedBranchPrefix = orchestration.SparseVerifiedBranchPrefix

type sparseVerifiedBundle = orchestration.SparseVerifiedBundle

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
	return orchestration.SparseWorkerPromptSection(sourceDir)
}

func (g *Gateway) nonGitWorkspaceSection(projectID string, direct bool) string {
	proj := g.projectSnapshot(projectID)
	if proj == nil || proj.GetIsGitRepo() || !g.canStageProjectWorkspace(projectID) {
		return ""
	}
	return orchestration.NonGitWorkspaceSection(proj.GetDir(), direct)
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
	if err := orchestration.ValidateSparseChildMeta(child, projectID, g.isProjectMainChatSession(child), g.localProjectThread(child), g.threadBusy(tid)); err != nil {
		return nil, err
	}
	if err := g.validateWorkspaceLocation(child); err != nil {
		return nil, err
	}
	return child, nil
}

func (g *Gateway) collectSparseVerifiedBundle(ctx context.Context, projectID, repo string, threadIDs []string) (sparseVerifiedBundle, error) {
	if !g.isNonGitProject(projectID) {
		return sparseVerifiedBundle{}, errors.New("sparse verification requires a non-Git project")
	}
	return orchestration.CollectSparseVerifiedBundle(ctx, repo, threadIDs, func(tid string) (*clefpb.Session, error) {
		return g.validateSparseChildSession(projectID, tid)
	})
}

func (g *Gateway) isSparseWritableChild(sessionID string) bool {
	child := g.sessionSnapshot(sessionID)
	if child == nil || child.GetWorktreeMode() != "worktree" || child.GetWorktreePath() == "" {
		return false
	}
	_, isSparse, err := projects.ReadSparseBaseline(child.GetWorktreePath())
	return err == nil && isSparse
}

func (g *Gateway) recordSparseVerifiedChange(sessionID string, v *clefpb.VerifiedChange) {
	if err := g.updateVerifiedChange(sessionID, v); err != nil {
		slog.Error("persist sparse verified change", "session", sessionID, "err", err)
	}
}

func (g *Gateway) stageSparseWaveVerifiedChange(ctx context.Context, parent *clefpb.Session, w orchestration.Wake) {
	if parent == nil || !g.isNonGitProject(w.ProjectID) {
		return
	}
	ids := orchestration.CollectSparseWaveThreadIDs(w, g.isSparseWritableChild)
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
	g.recordSparseVerifiedChange(parent.GetId(), bundle.ToProto())
	for _, tid := range bundle.ThreadIDs {
		g.refreshSparseThreadVerifiedChange(ctx, tid)
	}
}

func (g *Gateway) refreshSparseThreadVerifiedChange(ctx context.Context, sessionID string) {
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || sess.GetArchived() || sess.GetWorktreeMode() != "worktree" || sess.GetWorktreePath() == "" || g.isProjectMainChatSession(sess) {
		return
	}
	if !g.isNonGitProject(sess.GetProjectId()) {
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
		g.recordSparseVerifiedChange(sessionID, nil)
	} else {
		g.recordSparseVerifiedChange(sessionID, bundle.ToProto())
	}
	g.reconcileSparseParentVerifiedChange(ctx, sess.GetParentSessionId(), repo, sessionID)
}

func (g *Gateway) reconcileSparseParentVerifiedChange(ctx context.Context, parentID, repo, childID string) {
	parent := g.sessionSnapshot(parentID)
	vc := parent.GetVerifiedChange()
	if parent == nil || vc == nil {
		return
	}
	threadIDs, ok := orchestration.ParseSparseVerifiedThreadIDs(vc.GetBranch())
	if !ok || !slices.Contains(threadIDs, childID) {
		return
	}
	bundle, err := g.collectSparseVerifiedBundle(ctx, parent.GetProjectId(), repo, threadIDs)
	if err != nil || bundle.Commit != vc.GetCommit() {
		g.recordSparseVerifiedChange(parentID, nil)
	}
}

func (g *Gateway) advanceSessionSparseBaseline(ctx context.Context, child *clefpb.Session, repo string, appliedPaths []string) {
	newRev, newCommit, err := projects.AdvanceSparseBaseline(ctx, child.GetWorktreePath(), repo, appliedPaths)
	if err != nil {
		return
	}
	g.stateMu.Lock()
	orig := g.sessionsMeta[child.GetId()]
	var updated *clefpb.Session
	if orig != nil {
		updated = proto.CloneOf(orig)
		updated.BaselineRevision = newRev
		updated.BaseCommit = newCommit
		updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[child.GetId()] = updated
	}
	g.stateMu.Unlock()
	if updated != nil {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, updated.GetId(), updated)
	}
}

func (g *Gateway) finishSparseMerge(ctx context.Context, sess *clefpb.Session, v *clefpb.VerifiedChange, repo string, bundle sparseVerifiedBundle) {
	for idx, tid := range bundle.ThreadIDs {
		if child := g.sessionSnapshot(tid); child != nil {
			g.advanceSessionSparseBaseline(ctx, child, repo, bundle.Patches[idx].Paths)
		}
		g.recordSparseVerifiedChange(tid, nil)
	}
	g.recordSparseVerifiedChange(sess.GetId(), nil)
	mainID := g.projectMainSessionID(sess.GetProjectId())
	if mainID != "" && mainID != sess.GetId() && g.sessionSnapshot(mainID).GetVerifiedChange().GetCommit() == v.GetCommit() {
		g.recordSparseVerifiedChange(mainID, nil)
	}
	g.publishSystemNotice(sess.GetId(), "merged-"+v.GetCommit(), v.GetCommit()[:10]+" -> "+v.GetTargetBranch()+"\n"+strings.Join(v.GetFiles(), "\n"), false)
}

func (g *Gateway) mergeSparseVerifiedChange(ctx context.Context, sess *clefpb.Session, v *clefpb.VerifiedChange, requestedCommit string) (proto.Message, error) {
	threadIDs, err := orchestration.AuthorizeSparseMerge(sess, g.isProjectMainChatSession(sess), v, requestedCommit)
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
	if bundle.Commit != v.GetCommit() {
		return nil, errors.New("thread edits changed; review the diff again")
	}
	if err := projects.ApplySparsePatchesCAS(ctx, repo, bundle.BaseDigests, bundle.Patches); err != nil {
		return nil, err
	}
	g.finishSparseMerge(ctx, sess, v, repo, bundle)
	return &clefpb.MergeSessionResponse{SessionId: sess.GetId(), Merged: true, TargetBranch: v.GetTargetBranch()}, nil
}
