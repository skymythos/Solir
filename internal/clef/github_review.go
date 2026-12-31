package clef

import (
	"context"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func reviewActionError(err error) error {
	reason := orchestration.ReviewErrorReason(err)
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: reason, Domain: DomainClef, I18NKey: "err.rpc_failed", Detail: err.Error()}
}

func (g *Gateway) opGitHubReview(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, reviewActionError(orchestration.ErrReviewForbidden)
	}
	var in clefpb.GitHubReviewRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	a, err := orchestration.ParseReviewAction(&in)
	if err != nil {
		return nil, reviewActionError(err)
	}
	if a.RequiresWrite() {
		if !g.prWrites.TryLock() {
			return nil, reviewActionError(orchestration.ErrReviewChanged)
		}
		defer g.prWrites.Unlock()
	}
	return g.reviewWorkspacePR(ctx, &in, a)
}

func (g *Gateway) reviewWorkspacePR(ctx context.Context, in *clefpb.GitHubReviewRequest, a orchestration.PRAction) (*clefpb.GitHubReview, error) {
	if in.ProjectId == "" || g.sshHostForWorkspace(in.ProjectId, in.SessionId) != "" {
		return nil, reviewActionError(orchestration.ErrReviewForbidden)
	}
	if in.SessionId != "" && g.sessionSnapshot(in.SessionId).GetArchived() {
		return nil, reviewActionError(orchestration.ErrReviewForbidden)
	}
	_, dir, err := g.resolveWorkspaceActionDir(in.ProjectId, in.SessionId)
	if err != nil {
		return nil, reviewActionError(orchestration.ErrReviewForbidden)
	}
	_, root, err := g.resolveLocalProjectDir(in.ProjectId)
	if err != nil {
		return nil, reviewActionError(orchestration.ErrReviewForbidden)
	}
	ctx, cancel := pullReviewBudget.bind(ctx)
	defer cancel()
	result, err := a.Review(ctx, root, dir)
	if err != nil {
		return nil, reviewActionError(err)
	}
	return result, nil
}
