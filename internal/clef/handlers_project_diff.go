package clef

import (
	"context"
	"fmt"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func (g *Gateway) opProjectDiff(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ProjectDiffRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProjectId())
	sid := strings.TrimSpace(in.GetSessionId())
	if isRepositoryReview(&in) {
		return g.repositoryReview(ctx, conn, &in)
	}
	if isTurnReview(&in) {
		return g.turnReview(ctx, conn, &in)
	}
	if in.GetPreviewPath() != "" {
		return g.projectReviewMedia(ctx, conn, pid, sid, &in)
	}
	if err := checkDiffSource(&in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForWorkspace(pid, sid); hostID != "" {
		var resp clefpb.ProjectDiffResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &in, &resp); err != nil {
			return nil, err
		}
		resp.ReviewRevision, resp.ReviewStatus = "", nil
		return g.finishProjectDiff(sid, in.GetSource(), &resp)
	}
	before := g.reviewForDiff(ctx, conn, &in)
	rawFiles, err := g.readProjectChanges(ctx, pid, sid, &in)
	if err != nil {
		return nil, err
	}
	resp := &clefpb.ProjectDiffResponse{ProjectId: pid, Files: g.reviewFiles(rawFiles), Source: in.GetSource()}
	if before.Revision != "" && before.Revision == g.reviewForDiff(ctx, conn, &in).Revision {
		resp.ReviewRevision = before.Revision
		resp.ReviewStatus = gitStatusToPB(before.Status)
	}
	return g.finishProjectDiff(sid, in.GetSource(), resp)
}

func isRepositoryReview(in *clefpb.ProjectDiffRequest) bool {
	return in.GetRootKey() != "" || in.GetCommitSha() != "" || in.GetSource() == "commit"
}

func checkDiffSource(in *clefpb.ProjectDiffRequest) error {
	if in.GetContextPath() != "" && !in.GetFullContext() {
		return fmt.Errorf("full context is required for a file expansion")
	}
	if in.GetSource() == "" && (in.GetBaseBranch() != "" || in.GetIgnoreWhitespace() || in.GetFullContext()) {
		return fmt.Errorf("a review source is required")
	}
	return nil
}

func (g *Gateway) finishProjectDiff(sid, source string, resp *clefpb.ProjectDiffResponse) (proto.Message, error) {
	if resp.GetSource() != source {
		return nil, fmt.Errorf("review source unavailable on this host")
	}
	if source == "" {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_DIFFS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DIFF_UPDATED, sid, resp)
	}
	return resp, nil
}

func (g *Gateway) collectProjectDiffFiles(ctx context.Context, projectID, sessionID string) ([]projects.DiffFile, error) {
	return g.readProjectChanges(ctx, projectID, sessionID, nil)
}

func (g *Gateway) readProjectChanges(ctx context.Context, projectID, sessionID string, in *clefpb.ProjectDiffRequest) ([]projects.DiffFile, error) {
	dir, err := g.resolveSessionDir(projectID, sessionID)
	if err != nil {
		return nil, err
	}
	files, err := readChanges(ctx, dir, g.reviewBaseCommit(sessionID), in)
	if err == nil && in != nil && in.GetContextPath() == "" {
		projects.MarkGeneratedChanges(ctx, dir, files)
	}
	return files, err
}

func (g *Gateway) reviewBaseCommit(sessionID string) string {
	if sessionID == "" {
		return ""
	}
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || strings.TrimSpace(sess.GetWorktreePath()) == "" {
		return ""
	}
	return sess.GetBaseCommit()
}

func (g *Gateway) projectReviewMedia(ctx context.Context, conn *peerConn, pid, sid string, in *clefpb.ProjectDiffRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "previewing change media requires local native host"); err != nil {
		return nil, err
	}
	if in.GetContextPath() != "" || in.GetFullContext() || in.GetIgnoreWhitespace() || g.sshHostForWorkspace(pid, sid) != "" {
		return nil, fmt.Errorf("media comparison is unavailable for this selection")
	}
	dir, err := g.resolveSessionDir(pid, sid)
	if err != nil {
		return nil, err
	}
	opts := projects.ReviewOptions{Source: in.GetSource(), BaseBranch: in.GetBaseBranch()}
	preview, err := projects.ReviewFileMedia(ctx, dir, g.reviewBaseCommit(sid), in.GetPreviewPath(), opts)
	if err != nil {
		return nil, err
	}
	return &clefpb.ProjectDiffResponse{ProjectId: pid, Source: opts.Source, Preview: &clefpb.ReviewMedia{
		Path: in.GetPreviewPath(), MediaType: preview.MediaType, Before: preview.Before, After: preview.After,
	}}, nil
}

func readChanges(ctx context.Context, dir, baseCommit string, in *clefpb.ProjectDiffRequest) ([]projects.DiffFile, error) {
	if in.GetSource() != "" {
		return projects.ReviewChanges(ctx, dir, baseCommit, projects.ReviewOptions{Source: in.GetSource(), BaseBranch: in.GetBaseBranch(), IgnoreWhitespace: in.GetIgnoreWhitespace(), FullContext: in.GetFullContext(), ContextPath: in.GetContextPath()})
	}
	_, files := projects.CollectWorktreeDiff(ctx, dir, baseCommit)
	return files, nil
}
