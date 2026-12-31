package orchestration

import (
	"context"
	"errors"
	"slices"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/projects/pullrequest"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

var (
	ErrReviewForbidden = pullrequest.ErrReviewForbidden
	ErrReviewChanged   = pullrequest.ErrReviewChanged
)

type PRAction struct {
	pullrequest.GitHubReviewAction
}

func (a PRAction) RequiresWrite() bool {
	return a.Action != pullrequest.ActionLoad && a.Action != pullrequest.ActionFiles
}

func (a PRAction) Review(ctx context.Context, root, dir string) (*clefpb.GitHubReview, error) {
	result, err := pullrequest.ReviewGitHubPR(ctx, root, dir, a.GitHubReviewAction)
	if err != nil {
		return nil, err
	}
	return reviewResponse(&result), nil
}

func ParseReviewAction(in *clefpb.GitHubReviewRequest) (PRAction, error) {
	a, err := reviewAction(in)
	return PRAction{a}, err
}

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
		Id: t.ID, Path: t.Path, LeftSide: t.DiffSide == "LEFT", Line: projection.ClampIntToInt32(line), Resolved: t.IsResolved, Outdated: t.IsOutdated, CanResolve: canResolve, CanReply: t.ViewerCanReply, Comments: reviewComments(t.Comments.Nodes), Partial: len(t.Comments.Nodes) < t.Comments.TotalCount,
	}
	if len(t.Comments.Nodes) > 0 {
		result.DiffHunk = t.Comments.Nodes[0].DiffHunk
	}
	return result
}

func reviewResponse(r *pullrequest.GitHubReview) *clefpb.GitHubReview {
	msg := &clefpb.GitHubReview{
		Status: PRStatus(r.Status), FilesLoaded: r.FilesLoaded, Repository: r.Repository, Author: r.Author, Body: r.Body, Revision: r.Revision, Head: r.Head,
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
		msg.Files = append(msg.Files, &clefpb.GitHubReviewFile{Path: f.Path, Patch: f.Patch, PreviousPath: f.PreviousPath, Change: f.Change, Additions: projection.ClampIntToInt32(f.Additions), Deletions: projection.ClampIntToInt32(f.Deletions)})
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

func ReviewErrorReason(err error) string {
	reason := "PR_UNAVAILABLE"
	switch {
	case errors.Is(err, pullrequest.ErrReviewUnconfirmed):
		reason = "PR_UNCONFIRMED"
	case errors.Is(err, pullrequest.ErrReviewChanged):
		reason = "PR_CHANGED"
	case errors.Is(err, pullrequest.ErrReviewForbidden):
		reason = "PR_DENIED"
	}
	return reason
}

func PRStatus(st projects.GitHubPRStatus) *clefpb.GitHubPullRequestStatusResponse {
	checks := make([]*clefpb.GitHubCheckRun, 0, len(st.Checks))
	for _, c := range st.Checks {
		checks = append(checks, &clefpb.GitHubCheckRun{
			Name:       c.Name,
			Status:     c.Status,
			Conclusion: c.Conclusion,
			DetailsUrl: c.DetailsURL,
		})
	}
	return &clefpb.GitHubPullRequestStatusResponse{
		GhAvailable:    st.GHAvailable,
		HasPr:          st.HasPR,
		Number:         projection.ClampIntToInt32(st.Number),
		Title:          st.Title,
		State:          st.State,
		Url:            st.URL,
		HeadBranch:     st.HeadBranch,
		BaseBranch:     st.BaseBranch,
		Mergeable:      st.Mergeable,
		ReviewDecision: st.ReviewDecision,
		IsDraft:        st.IsDraft,
		Checks:         checks,
		Detail:         st.Detail,
	}
}

func BoundReview(child *clefpb.Session, url, head string) bool {
	if child == nil || child.ParentSessionId == "" || child.Archived || child.PendingApproval || child.SideChat || child.ClusterId != "" || !slices.Contains(child.BoundPrUrls, url) {
		return false
	}
	if child.GetLatestRun().GetStatus() != sessionlog.RunDone || child.LatestRun.RunId == "" {
		return false
	}
	return slices.ContainsFunc(child.ThreadPullRequests, matchesPR(child.LatestRun.RunId, url, head))
}

func matchesPR(run, url, head string) func(*clefpb.ThreadPullRequest) bool {
	return func(pr *clefpb.ThreadPullRequest) bool {
		return pr.GetUrl() == url && pr.GetHeadSha() == head && pr.GetRunId() == run && pr.GetRepairOpen()
	}
}
