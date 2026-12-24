package clef

import (
	"context"
	"errors"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"google.golang.org/protobuf/proto"
)

func reviewComments(rows []projects.GitHubReviewComment) []*clefpb.GitHubReviewComment {
	comments := make([]*clefpb.GitHubReviewComment, 0, len(rows))
	for _, c := range rows {
		comments = append(comments, &clefpb.GitHubReviewComment{Id: c.ID, Author: c.Author.Login, IsBot: c.Author.IsBot(), Body: c.Body, CreatedAt: c.CreatedAt, Url: c.URL})
	}
	return comments
}

func reviewThread(t projects.GitHubReviewThread) *clefpb.GitHubReviewThread {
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

func reviewResponse(r *projects.GitHubReview) *clefpb.GitHubReview {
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

func reviewAction(in *clefpb.GitHubReviewRequest) (projects.GitHubReviewAction, error) {
	a := projects.GitHubReviewAction{Action: in.Action, Number: int(in.Number), ThreadID: in.ThreadId, Revision: in.Revision, Body: strings.TrimSpace(in.Body)}
	a.CommitSHA = in.CommitSha
	if a.CommitSHA != "" && a.Action != "files" {
		return a, projects.ErrReviewForbidden
	}
	if a.Action == "load" {
		return a, nil
	}
	if a.Number <= 0 || len(a.Revision) != 64 {
		return a, projects.ErrReviewForbidden
	}
	if a.Action == "files" && a.ThreadID == "" && a.Body == "" {
		return a, nil
	}
	return discussionAction(a)
}

func discussionAction(a projects.GitHubReviewAction) (projects.GitHubReviewAction, error) {
	if a.ThreadID == "" || len(a.ThreadID) > 256 {
		return a, projects.ErrReviewForbidden
	}
	switch a.Action {
	case "reply":
		if a.Body == "" || len(a.Body) > 65536 {
			return a, projects.ErrReviewForbidden
		}
	case "resolve", "reopen":
		if a.Body != "" {
			return a, projects.ErrReviewForbidden
		}
	default:
		return a, projects.ErrReviewForbidden
	}
	return a, nil
}

func reviewActionError(err error) error {
	reason := "PR_UNAVAILABLE"
	switch {
	case errors.Is(err, projects.ErrReviewUnconfirmed):
		reason = "PR_UNCONFIRMED"
	case errors.Is(err, projects.ErrReviewChanged):
		reason = "PR_CHANGED"
	case errors.Is(err, projects.ErrReviewForbidden):
		reason = "PR_DENIED"
	}
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: reason, Domain: DomainClef, I18NKey: "err.rpc_failed", Detail: err.Error()}
}

func (g *Gateway) opGitHubReview(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, reviewActionError(projects.ErrReviewForbidden)
	}
	var in clefpb.GitHubReviewRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	a, err := reviewAction(&in)
	if err != nil {
		return nil, reviewActionError(err)
	}
	if a.Action != "load" && a.Action != "files" {
		if !g.prWrites.TryLock() {
			return nil, reviewActionError(projects.ErrReviewChanged)
		}
		defer g.prWrites.Unlock()
	}
	return g.reviewWorkspacePR(ctx, &in, a)
}

func (g *Gateway) reviewWorkspacePR(ctx context.Context, in *clefpb.GitHubReviewRequest, a projects.GitHubReviewAction) (*clefpb.GitHubReview, error) {
	if in.ProjectId == "" || g.sshHostForWorkspace(in.ProjectId, in.SessionId) != "" {
		return nil, reviewActionError(projects.ErrReviewForbidden)
	}
	if in.SessionId != "" && g.sessionSnapshot(in.SessionId).GetArchived() {
		return nil, reviewActionError(projects.ErrReviewForbidden)
	}
	_, dir, err := g.resolveWorkspaceActionDir(in.ProjectId, in.SessionId)
	if err != nil {
		return nil, reviewActionError(projects.ErrReviewForbidden)
	}
	_, root, err := g.resolveLocalProjectDir(in.ProjectId)
	if err != nil {
		return nil, reviewActionError(projects.ErrReviewForbidden)
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	result, err := projects.ReviewGitHubPR(ctx, root, dir, a)
	if err != nil {
		return nil, reviewActionError(err)
	}
	return reviewResponse(&result), nil
}
