package clef

import (
	"bytes"
	"context"
	"errors"
	"log/slog"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) finishTurnSnapshot(sid, run string) {
	cp, ok := g.turnCheckpoint(sid, run)
	if !ok || cp.TreeSHA == "" || cp.AfterTree != "" {
		return
	}
	ctx, cancel := turnSnapshotBudget.bind(g.baseCtx)
	defer cancel()
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	dir, err := g.turnSnapshotDir(ctx, g.sessionSnapshot(sid))
	if err != nil || dir != cp.WorkDir {
		return
	}
	tree, _, captured, err := projects.CreateWorkspaceCheckpoint(ctx, g.cfg.SolirHome, dir, sid, run+"-after")
	if err != nil || !captured {
		slog.Warn("turn snapshot unavailable", "sessionId", sid, "run", run, "err", err)
		return
	}
	g.recordSessionCheckpoint(persistedCheckpoint{SessionID: sid, CheckpointID: run, AfterTree: tree})
}

func (g *Gateway) turnCheckpoint(sid, run string) (persistedCheckpoint, bool) {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	for _, cp := range g.sessionCheckpoints[sid] {
		if cp.CheckpointID == run && cp.SessionID == sid {
			return cp, true
		}
	}
	return persistedCheckpoint{}, false
}

func isTurnReview(in *clefpb.ProjectDiffRequest) bool {
	return in.Source == "turn" || in.Source == "last-turn" || in.TurnId != "" || in.SnapshotPath != "" || in.BeforeSnapshot
}

func missingTurnReview() error {
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: "SNAPSHOT_UNAVAILABLE", I18NKey: "err.snapshot_unavailable", Detail: "The saved version for this turn is unavailable."}
}

func (g *Gateway) resolveTurnReview(ctx context.Context, in *clefpb.ProjectDiffRequest) (persistedCheckpoint, error) {
	if g.cfg.Sessions == nil || in.BaseBranch != "" || (in.Source != "turn" && in.Source != "last-turn") {
		return persistedCheckpoint{}, missingTurnReview()
	}
	owner, run := g.reviewOrigin(in)
	sess := g.sessionSnapshot(owner)
	if sess == nil || sess.ProjectId != in.ProjectId || sess.Archived {
		return persistedCheckpoint{}, missingTurnReview()
	}
	cp, ok := g.turnCheckpoint(sess.Id, run)
	if !ok || !g.checkpointAvailable(ctx, sess, cp) {
		return persistedCheckpoint{}, missingTurnReview()
	}
	return cp, nil
}

func (g *Gateway) reviewOrigin(in *clefpb.ProjectDiffRequest) (string, string) {
	active := g.sessionSnapshot(in.SessionId)
	if active == nil || active.Archived || active.ProjectId != in.ProjectId || !g.localThread(active) {
		return "", ""
	}
	run := g.reviewRun(in, active)
	if run == "" && in.Source == "turn" {
		return "", ""
	}
	owner := active.Id
	if !active.SideChat && active.ParentSeq > 0 {
		if source, ok := g.cfg.Sessions.InheritedTurn(owner, run); ok {
			owner, run = source.SessionID, source.RunID
		}
	}
	return owner, run
}

func (g *Gateway) reviewRun(in *clefpb.ProjectDiffRequest, sess *clefpb.Session) string {
	run := in.TurnId
	if in.Source == "last-turn" && run == "" {
		history := g.cfg.Sessions.History(sess.Id)
		last := history.Latest
		if last.Status == sessionlog.RunAccepted || last.Status == sessionlog.RunRunning {
			last = history.Previous
		}
		run = last.ID
	}
	return run
}

func (g *Gateway) checkpointAvailable(ctx context.Context, sess *clefpb.Session, cp persistedCheckpoint) bool {
	if cp.TreeSHA == "" || cp.AfterTree == "" || cp.WorkDir == "" || cp.UserEventSeq <= 0 {
		return false
	}
	dir, err := g.turnSnapshotDir(ctx, sess)
	if err != nil || dir != cp.WorkDir {
		return false
	}
	events, _, err := g.cfg.Sessions.Page(sess.Id, cp.UserEventSeq+1, sess.Epoch, 1)
	return err == nil && len(events) == 1 && !events[0].Restored && events[0].Run != nil && events[0].Run.ID == cp.CheckpointID
}

func (g *Gateway) turnReview(ctx context.Context, conn *peerConn, in *clefpb.ProjectDiffRequest) (*clefpb.ProjectDiffResponse, error) {
	if conn == nil || !localReviewPeer(conn.peer) {
		return nil, nativeHostRequired("viewing saved workspace versions requires the local host")
	}
	cp, err := g.resolveTurnReview(ctx, in)
	if err != nil {
		return nil, err
	}
	return g.readSnapshot(ctx, cp, in)
}
func (g *Gateway) readSnapshot(ctx context.Context, cp persistedCheckpoint, in *clefpb.ProjectDiffRequest) (*clefpb.ProjectDiffResponse, error) {
	var err error
	opts := projects.ReviewOptions{Source: "turn", BeforeTree: cp.TreeSHA, AfterTree: cp.AfterTree, IgnoreWhitespace: in.IgnoreWhitespace, FullContext: in.FullContext, ContextPath: in.ContextPath}
	out := &clefpb.ProjectDiffResponse{ProjectId: in.ProjectId, Source: in.Source, TurnId: cp.CheckpointID}
	repoDir := projects.ResolveTurnSnapshotRepo(ctx, g.cfg.SolirHome, cp.WorkDir)
	switch {
	case in.SnapshotPath != "":
		if in.PreviewPath != "" || in.ContextPath != "" {
			return nil, errors.New("ambiguous snapshot request")
		}
		out.Snapshot, err = g.turnFile(ctx, cp, in)
	case in.PreviewPath != "":
		preview, readErr := projects.ReviewFileMedia(ctx, repoDir, "", in.PreviewPath, opts)
		if readErr != nil {
			return nil, readErr
		}
		out.Preview = &clefpb.ReviewMedia{Path: in.PreviewPath, MediaType: preview.MediaType, Before: preview.Before, After: preview.After}
	default:
		files, readErr := projects.ReviewChanges(ctx, repoDir, "", opts)
		if readErr != nil {
			return nil, readErr
		}
		out.Files = g.reviewFiles(files)
	}
	return out, err
}

func (g *Gateway) turnFile(ctx context.Context, cp persistedCheckpoint, in *clefpb.ProjectDiffRequest) (*clefpb.ReadFileResponse, error) {
	tree := cp.AfterTree
	if in.BeforeSnapshot {
		tree = cp.TreeSHA
	}
	repoDir := projects.ResolveTurnSnapshotRepo(ctx, g.cfg.SolirHome, cp.WorkDir)
	meta, data, err := projects.TurnFile(ctx, repoDir, tree, in.SnapshotPath)
	if err != nil {
		return nil, err
	}
	if meta.Text {
		return g.readPreviewDocument(ctx, &clefpb.ReadFileRequest{}, meta, bytes.NewReader(data))
	}
	raw, truncated, err := readBoundedFileBytes(bytes.NewReader(data), meta.Size, maxBinaryFileReadBytes)
	if err != nil {
		return nil, err
	}
	return &clefpb.ReadFileResponse{RelPath: meta.Path, Revision: meta.Revision, MediaType: meta.MediaType, IsBinary: true, RawBytes: raw, TotalSize: meta.Size, Truncated: truncated}, nil
}

func (g *Gateway) reviewFiles(raw []projects.DiffFile) []*clefpb.DiffFile {
	files := make([]*clefpb.DiffFile, 0, len(raw))
	for _, f := range raw {
		files = append(files, &clefpb.DiffFile{Path: f.Path, Added: clampInt32(f.Added), Deleted: clampInt32(f.Deleted), Patch: g.scrubber.ScrubString(f.Patch), Generated: f.Generated})
	}
	return files
}

func (g *Gateway) turnSnapshotDir(ctx context.Context, sess *clefpb.Session) (string, error) {
	if sess == nil || !g.localProjectThread(sess) || sess.SideChat {
		return "", missingTurnReview()
	}
	if sess.WorkspaceId == "" && !g.isProjectMainChatSession(sess) {
		if g.localReviewSession(sess.ProjectId, sess.Id) == nil {
			return "", missingTurnReview()
		}
		return g.resolveWritableSessionDir(sess.ProjectId, sess.Id)
	}
	if g.sshHostForWorkspace(sess.ProjectId, sess.Id) != "" {
		return "", missingTurnReview()
	}
	dir, err := g.workspaceRootDir(sess)
	if err != nil || dir == "" {
		return "", missingTurnReview()
	}
	return g.checkTurnSnapshotRoot(ctx, sess.ProjectId, dir)
}

func (g *Gateway) checkTurnSnapshotRoot(ctx context.Context, projectID, dir string) (string, error) {
	prefix, err := projects.RunGit(ctx, dir, "rev-parse", "--show-prefix")
	if err == nil && prefix == "\n" {
		return dir, nil
	}
	if err != nil && g.isNonGitProject(projectID) && !projects.IsInsideGitWorkTree(ctx, dir) {
		return dir, nil
	}
	return "", missingTurnReview()
}

func (g *Gateway) workspaceDelivery(ctx context.Context, s *clefpb.Session, run string) projects.DiffManifest {
	cp, ok := g.turnCheckpoint(s.Id, run)
	if !ok || cp.TreeSHA == "" || cp.AfterTree == "" || !g.checkpointAvailable(ctx, s, cp) {
		return projects.DiffManifest{}
	}
	opts := projects.ReviewOptions{Source: "turn", BeforeTree: cp.TreeSHA, AfterTree: cp.AfterTree}
	repoDir := projects.ResolveTurnSnapshotRepo(ctx, g.cfg.SolirHome, cp.WorkDir)
	files, err := projects.ReviewChanges(ctx, repoDir, "", opts)
	return projects.DiffManifest{Files: files, Complete: err == nil}
}
