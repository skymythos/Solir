package clef

import (
	"context"
	"errors"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects/pullrequest"
	"google.golang.org/protobuf/proto"
)

const maxReviewThreadID = 256

func reviewComments(rows []pullrequest.GitHubReviewComment) []*clefpb.GitHubReviewComment {
	comments := make([]*clefpb.GitHubReviewComment, 0, len(rows))
	for _, c := range rows {
		comments = append(comments, &clefpb.GitHubReviewComment{Id: c.ID, Author: c.Author.Login, IsBot: c.Author.IsBot(), Body: c.Body, CreatedAt: c.CreatedAt, Url: c.URL})
	}
	return comments
}

func reviewThread(t pullrequest.GitHubReviewThread) *clefpb.GitHubReviewThread {
	canResolve := t.ViewerCanResolve
	if t.IsResolved {
		canResolve = t.ViewerCanUnresolve
	}
	line := t.Line
	if line == 0 {
		line = t.OriginalLine
	}
	result := &clefpb.GitHubReviewThread{
		Id: t.ID, Path: t.Path, LeftSide: t.DiffSide == "LEFT", Line: clampInt32(line), Resolved: t.IsResolved, Outdated: t.IsOutdated, CanResolve: canResolve, CanReply: t.ViewerCanReply, Comments: reviewComments(t.Comments.Nodes), Partial: len(t.Comments.Nodes) < t.Comments.TotalCount,
	}
	if len(t.Comments.Nodes) > 0 {
		result.DiffHunk = t.Comments.Nodes[0].DiffHunk
	}
	return result
}

func reviewResponse(r *pullrequest.GitHubReview) *clefpb.GitHubReview {
	msg := &clefpb.GitHubReview{
		Status: gitHubPRStatusToPB(r.Status), FilesLoaded: r.FilesLoaded, Repository: r.Repository, Author: r.Author, Body: r.Body, Revision: r.Revision, Head: r.Head,
		Comments: reviewComments(r.Comments), Partial: r.Partial, Viewer: r.Viewer, CreatedAt: r.CreatedAt,
	}
	msg.CommitSha = r.CommitSHA
	for _, c := range r.Commits {
		msg.Commits = append(msg.Commits, &clefpb.GitHubReviewCommit{Sha: c.SHA, ParentSha: c.ParentSHA, Title: c.Title})
	}
	for _, e := range r.Events {
		msg.Events = append(msg.Events, &clefpb.GitHubReviewEvent{Id: e.ID, Kind: e.Kind, Author: e.Author, CreatedAt: e.CreatedAt, Url: e.URL, Subject: e.Subject, IsBot: e.IsBot})
	}
	for _, reviewer := range r.Reviewers {
		msg.Reviewers = append(msg.Reviewers, &clefpb.GitHubReviewer{Name: reviewer.Name, State: reviewer.State})
	}
	for _, row := range r.Threads {
		msg.Threads = append(msg.Threads, reviewThread(row))
	}
	for _, f := range r.Files {
		msg.Files = append(msg.Files, &clefpb.GitHubReviewFile{Path: f.Path, Patch: f.Patch, PreviousPath: f.PreviousPath, Change: f.Change, Additions: clampInt32(f.Additions), Deletions: clampInt32(f.Deletions)})
	}
	return msg
}

func reviewAction(in *clefpb.GitHubReviewRequest) (pullrequest.GitHubReviewAction, error) {
	a := pullrequest.GitHubReviewAction{Action: in.Action, Number: int(in.Number), ThreadID: in.ThreadId, Revision: in.Revision, Body: strings.TrimSpace(in.Body)}
	a.CommitSHA = in.CommitSha
	if a.CommitSHA != "" && a.Action != pullrequest.ActionFiles {
		return a, pullrequest.ErrReviewForbidden
	}
	if a.Action == pullrequest.ActionLoad {
		return a, nil
	}
	if a.Number <= 0 || len(a.Revision) != 64 {
		return a, pullrequest.ErrReviewForbidden
	}
	if a.Action == pullrequest.ActionFiles && a.ThreadID == "" && a.Body == "" {
		return a, nil
	}
	return discussionAction(a)
}

func discussionAction(a pullrequest.GitHubReviewAction) (pullrequest.GitHubReviewAction, error) {
	if a.ThreadID == "" || len(a.ThreadID) > maxReviewThreadID {
		return a, pullrequest.ErrReviewForbidden
	}
	switch a.Action {
	case pullrequest.ActionReply:
		if a.Body == "" || len(a.Body) > pullrequest.MaxReplyBytes {
			return a, pullrequest.ErrReviewForbidden
		}
	case pullrequest.ActionResolve, pullrequest.ActionReopen:
		if a.Body != "" {
			return a, pullrequest.ErrReviewForbidden
		}
	default:
		return a, pullrequest.ErrReviewForbidden
	}
	return a, nil
}

func reviewActionError(err error) error {
	reason := "PR_UNAVAILABLE"
	switch {
	case errors.Is(err, pullrequest.ErrReviewUnconfirmed):
		reason = "PR_UNCONFIRMED"
	case errors.Is(err, pullrequest.ErrReviewChanged):
		reason = "PR_CHANGED"
	case errors.Is(err, pullrequest.ErrReviewForbidden):
		reason = "PR_DENIED"
	}
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: reason, Domain: DomainClef, I18NKey: "err.rpc_failed", Detail: err.Error()}
}

func (g *Gateway) opGitHubReview(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, reviewActionError(pullrequest.ErrReviewForbidden)
	}
	var in clefpb.GitHubReviewRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	a, err := reviewAction(&in)
	if err != nil {
		return nil, reviewActionError(err)
	}
	if a.Action != pullrequest.ActionLoad && a.Action != pullrequest.ActionFiles {
		if !g.prWrites.TryLock() {
			return nil, reviewActionError(pullrequest.ErrReviewChanged)
		}
		defer g.prWrites.Unlock()
	}
	return g.reviewWorkspacePR(ctx, &in, a)
}

func (g *Gateway) reviewWorkspacePR(ctx context.Context, in *clefpb.GitHubReviewRequest, a pullrequest.GitHubReviewAction) (*clefpb.GitHubReview, error) {
	if in.ProjectId == "" || g.sshHostForWorkspace(in.ProjectId, in.SessionId) != "" {
		return nil, reviewActionError(pullrequest.ErrReviewForbidden)
	}
	if in.SessionId != "" && g.sessionSnapshot(in.SessionId).GetArchived() {
		return nil, reviewActionError(pullrequest.ErrReviewForbidden)
	}
	_, dir, err := g.resolveWorkspaceActionDir(in.ProjectId, in.SessionId)
	if err != nil {
		return nil, reviewActionError(pullrequest.ErrReviewForbidden)
	}
	_, root, err := g.resolveLocalProjectDir(in.ProjectId)
	if err != nil {
		return nil, reviewActionError(pullrequest.ErrReviewForbidden)
	}
	ctx, cancel := pullReviewBudget.bind(ctx)
	defer cancel()
	result, err := pullrequest.ReviewGitHubPR(ctx, root, dir, a)
	if err != nil {
		return nil, reviewActionError(err)
	}
	return reviewResponse(&result), nil
}
