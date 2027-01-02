package clef

import (
	"context"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

type reviewRequest interface {
	proto.Message
	GetProjectId() string
	GetSessionId() string
	GetExpectedReview() string
}

func parseReviewRequest(req *clefpb.RpcRequest) (reviewRequest, error) {
	var in reviewRequest
	switch req.GetOp() {
	case clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE:
		in = &clefpb.GitStageUnstageRequest{}
	case clefpb.ClefOp_CLEF_OP_GIT_CHANGE_HUNK:
		in = &clefpb.GitChangeHunkRequest{}
	case clefpb.ClefOp_CLEF_OP_GIT_DISCARD:
		in = &clefpb.GitDiscardRequest{}
	case clefpb.ClefOp_CLEF_OP_GIT_COMMIT:
		in = &clefpb.GitCommitRequest{}
	default:
		return nil, protectedReview()
	}
	if err := proto.Unmarshal(req.GetPayload(), in); err != nil {
		return nil, err
	}
	if len(in.GetExpectedReview()) != 64 {
		return nil, protectedReview()
	}
	return in, nil
}

func protectedReview() error {
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, Reason: "WORKSPACE_PROTECTED", Domain: DomainClef, I18NKey: "err.unsupported_op", Detail: "Review a verified local copy before changing it"}
}

func localReviewPeer(peer PeerContext) bool {
	return isLocalIPCTransport(peer.Transport) && peer.Principal.Kind == "local"
}

func localReviewEnv(env clefpb.ExecutionEnvironment) bool {
	return env == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_LOCAL || env == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_UNSPECIFIED
}

func (g *Gateway) localReviewSession(pid, sid string) *clefpb.Session {
	sess, proj := g.sessionSnapshot(sid), g.projectSnapshot(pid)
	if pid == "" || sid == "" || sess.GetId() != sid || proj.GetId() != pid || sess.GetProjectId() != pid {
		return nil
	}
	if !localReviewEnv(sess.GetExecutionEnv()) || !localReviewEnv(proj.GetExecutionEnv()) || g.sshHostForWorkspace(pid, sid) != "" {
		return nil
	}
	if !hasReviewBaseline(sess) {
		return nil
	}
	return sess
}
func hasReviewBaseline(sess *clefpb.Session) bool {
	return sess.GetBaselineRevision() != "" && sess.GetBranch() != "" && (sess.GetBaselineMode() == "current" || sess.GetBaselineMode() == "head")
}

func (g *Gateway) currentReview(ctx context.Context, pid, sid string) (string, projects.ReviewVersion, error) {
	sess := g.localReviewSession(pid, sid)
	if sess == nil {
		return "", projects.ReviewVersion{}, protectedReview()
	}
	dir, err := g.resolveWritableSessionDir(pid, sid)
	if err != nil || dir != sess.GetWorktreePath() {
		return "", projects.ReviewVersion{}, protectedReview()
	}
	v, err := projects.ReadReviewVersion(ctx, dir, sess.GetBaseCommit())
	if err != nil || g.scrubber.ScrubString(v.Status.Branch) != v.Status.Branch {
		return "", projects.ReviewVersion{}, protectedReview()
	}
	for _, file := range v.Status.Files {
		if g.scrubber.ScrubString(file.Path) != file.Path {
			return "", projects.ReviewVersion{}, protectedReview()
		}
	}
	return dir, v, nil
}

func (g *Gateway) reviewForDiff(ctx context.Context, conn *peerConn, in *clefpb.ProjectDiffRequest) projects.ReviewVersion {
	if conn == nil || !localReviewPeer(conn.peer) || in.GetSource() == "" || in.GetSource() == "branch" || in.GetContextPath() != "" {
		return projects.ReviewVersion{}
	}
	_, v, err := g.currentReview(ctx, in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return projects.ReviewVersion{}
	}
	return v
}

func (g *Gateway) opReviewMutation(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if conn == nil || !localReviewPeer(conn.peer) {
		return nil, protectedReview()
	}
	in, err := parseReviewRequest(req)
	if err != nil {
		return nil, err
	}
	if !g.worktreeMu.TryLock() {
		return nil, protectedReview()
	}
	defer g.worktreeMu.Unlock()
	ctx, cancel := reviewMutationBudget.bind(ctx)
	defer cancel()
	dir, v, err := g.currentReview(ctx, in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if v.Revision != in.GetExpectedReview() {
		return nil, &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: "REVIEW_CHANGED", Domain: DomainClef, I18NKey: "err.rpc_failed", Detail: "The reviewed changes are out of date"}
	}
	if commit, ok := in.(*clefpb.GitCommitRequest); ok {
		if commit.GetAmend() {
			return nil, protectedReview()
		}
		result, err := v.Commit(ctx, dir, commit.GetMessage(), commit.GetIncludePaths())
		if err != nil {
			return nil, err
		}
		return &clefpb.GitCommitResponse{CommitSha: result.CommitSHA, Summary: result.Summary}, nil
	}
	if err := changeReviewedPaths(ctx, dir, v, in); err != nil {
		return nil, err
	}
	g.refreshSparseThreadVerifiedChange(ctx, in.GetSessionId())
	status, err := projects.GitStatus(ctx, dir)
	if err != nil {
		return nil, err
	}
	return gitStatusToPB(status), nil
}

func changeReviewedPaths(ctx context.Context, dir string, v projects.ReviewVersion, req reviewRequest) error {
	switch in := req.(type) {
	case *clefpb.GitStageUnstageRequest:
		if in.GetAll() || in.GetPatch() != "" || v.CheckPaths(in.GetPaths(), in.GetStage(), true) != nil {
			return protectedReview()
		}
		return projects.GitStageUnstage(ctx, dir, in.GetPaths(), in.GetStage(), false, "")
	case *clefpb.GitChangeHunkRequest:
		if v.CheckPaths([]string{in.GetPath()}, in.GetAction() != projects.ReviewUnstage, false) != nil {
			return protectedReview()
		}
		return projects.ChangeHunk(ctx, dir, projects.HunkAction{Path: in.GetPath(), Patch: in.GetPatch(), Action: in.GetAction()})
	case *clefpb.GitDiscardRequest:
		if v.CheckPaths(in.GetPaths(), true, in.GetIncludeUntracked()) != nil {
			return protectedReview()
		}
		return projects.GitDiscard(ctx, dir, in.GetPaths(), in.GetIncludeUntracked())
	default:
		return protectedReview()
	}
}
