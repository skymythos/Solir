package pullrequest

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/projects"
)

const (
	threadPageLimit = 5
	MaxReplyBytes   = 65536
)

const (
	ActionReply   = "reply"
	ActionResolve = "resolve"
	ActionReopen  = "reopen"
	ActionFiles   = "files"
	ActionLoad    = "load"
)

var (
	ErrReviewChanged     = errors.New("the pull request has changed")
	ErrReviewUnconfirmed = errors.New("refresh this pull request before trying again")
	ErrReviewForbidden   = errors.New("this discussion cannot be updated")
)

type GitHubReview struct {
	Commits     []GitHubReviewCommit
	CommitSHA   string
	FilesLoaded bool
	Status      projects.GitHubPRStatus
	Repository  string
	Viewer      string
	CreatedAt   string
	Reviewers   []GitHubReviewer
	Events      []GitHubReviewEvent
	Head        string
	Body        string
	Author      string
	Revision    string
	Threads     []GitHubReviewThread
	Comments    []GitHubReviewComment
	Files       []GitHubReviewFile
	Partial     bool
}

type GitHubReviewAction struct {
	CommitSHA string
	Action    string
	Number    int
	Revision  string
	ThreadID  string
	Body      string
}

func githubCheckout(ctx context.Context, projectDir, dir string) (githubBranch, error) {
	origin, err := projects.RunGit(ctx, projectDir, "remote", "get-url", "origin")
	if err != nil {
		return githubBranch{}, errors.New("GitHub origin required")
	}
	repo, ok := projects.GitHubRepository(origin)
	if !ok {
		return githubBranch{}, errors.New("unsupported GitHub remote")
	}
	branch, err := projects.RunGit(ctx, dir, "symbolic-ref", "--short", "HEAD")
	if err != nil {
		return githubBranch{}, errors.New("switch to a branch to view its pull request")
	}
	cli, err := locateCLI()
	if err != nil {
		return githubBranch{}, errors.New("gh CLI not found in PATH")
	}
	return githubBranch{dir: dir, cli: cli, repo: repo, branch: strings.TrimSpace(branch)}, nil
}

type reviewClient interface {
	View(context.Context, string, string, string) (projects.GitHubPRStatus, error)
	Fetch(context.Context, string, string) (string, error)
	GraphQL(context.Context, string, []byte) ([]byte, error)
}

var locateCLI = func() (reviewClient, error) { return projects.FindPullRequestCLI() }

func (b githubBranch) status(ctx context.Context) (projects.GitHubPRStatus, error) {
	return b.cli.View(ctx, b.dir, b.repo, b.branch)
}

func (b githubBranch) matches(pr *pullRequest, repo string, st projects.GitHubPRStatus) bool {
	url := fmt.Sprintf("https://github.com/%s/pull/%d", b.repo, st.Number)
	return pr.ID != "" && pr.Number == st.Number && pr.HeadRefOid != "" && pr.HeadRefOid == st.HeadOID && pr.BaseRefOid == st.BaseOID && pr.HeadRefName == b.branch &&
		strings.EqualFold(repo, b.repo) && strings.EqualFold(pr.HeadRepository.NameWithOwner, b.repo) &&
		strings.EqualFold(pr.URL, url) && strings.EqualFold(pr.URL, st.URL) && pr.State == st.State
}

func (b githubBranch) read(ctx context.Context) (GitHubReview, error) {
	status, err := b.status(ctx)
	if err != nil || !status.HasPR {
		return GitHubReview{Status: status, Repository: b.repo}, err
	}
	owner, name, _ := strings.Cut(b.repo, "/")
	vars := map[string]any{"owner": owner, "name": name, "number": status.Number}
	var result GitHubReview
	var version string
	for page := range threadPageLimit {
		vars["details"] = page == 0
		var data reviewData
		if err := b.query(ctx, reviewQuery, vars, &data); err != nil {
			return GitHubReview{}, err
		}
		pr := &data.Repository.PullRequest
		if !b.matches(pr, data.Repository.NameWithOwner, status) || data.Viewer.Login == "" {
			return GitHubReview{}, ErrReviewChanged
		}
		if page == 0 {
			result = initialReview(status, &data)
			version = pr.UpdatedAt
		}
		if !result.samePage(&data, version) {
			return GitHubReview{}, ErrReviewChanged
		}
		result.appendThreads(pr.ReviewThreads.Nodes)
		if !pr.ReviewThreads.PageInfo.HasNextPage {
			break
		}
		if page == threadPageLimit-1 {
			result.Partial = true
		}
		vars["after"] = pr.ReviewThreads.PageInfo.EndCursor
	}
	fingerprint, err := json.Marshal([]any{b.dir, result.Repository, result.Head, status.BaseOID, result.Viewer, status.Number, status.State, version, result.Commits, result.Threads})
	if err != nil {
		return GitHubReview{}, err
	}
	sum := sha256.Sum256(fingerprint)
	result.Revision = hex.EncodeToString(sum[:])
	return result, nil
}

func (r *GitHubReview) appendThreads(threads []GitHubReviewThread) {
	for i := range threads {
		threads[i].includeRoot()
	}
	r.Threads = append(r.Threads, threads...)
}

func (r *GitHubReview) samePage(data *reviewData, updated string) bool {
	pr := &data.Repository.PullRequest
	return pr.HeadRefOid == r.Head && data.Viewer.Login == r.Viewer && pr.UpdatedAt == updated
}

func initialReview(status projects.GitHubPRStatus, data *reviewData) GitHubReview {
	pr := &data.Repository.PullRequest
	comments := pr.Comments.Nodes
	for _, review := range pr.Reviews.Nodes {
		if strings.TrimSpace(review.Body) != "" {
			comments = append(comments, review)
		}
	}
	slices.SortStableFunc(comments, func(a, b GitHubReviewComment) int { return strings.Compare(a.CreatedAt, b.CreatedAt) })
	return GitHubReview{
		Status: status, Repository: data.Repository.NameWithOwner, Viewer: data.Viewer.Login, Head: pr.HeadRefOid,
		Author: pr.Author.Login, Body: pr.Body, Comments: comments, Files: pr.Files.Nodes,
		CreatedAt: pr.CreatedAt, Reviewers: pr.reviewers(), Events: pr.events(),
		Partial: pr.partial() || pr.Commits.partial(), Commits: pr.versions(),
	}
}

func (r *GitHubReview) target(a GitHubReviewAction) (*GitHubReviewThread, error) {
	if r.Status.Number != a.Number || a.Revision == "" || r.Revision != a.Revision || !r.Status.HasPR {
		return nil, ErrReviewChanged
	}
	if r.Status.State != projects.PullRequestOpen || a.ThreadID == "" {
		return nil, ErrReviewForbidden
	}
	for i := range r.Threads {
		if r.Threads[i].ID == a.ThreadID {
			return &r.Threads[i], nil
		}
	}
	return nil, ErrReviewChanged
}

func (t *GitHubReviewThread) mutation(a GitHubReviewAction) (string, map[string]any, error) {
	vars := map[string]any{"id": t.ID}
	switch {
	case a.Action == ActionReply && t.ViewerCanReply && a.Body != "" && len(a.Body) <= MaxReplyBytes:
		vars["body"] = a.Body
		return replyMutation, vars, nil
	case a.Action == ActionResolve && t.ViewerCanResolve && !t.IsResolved:
		return resolveMutation, vars, nil
	case a.Action == ActionReopen && t.ViewerCanUnresolve && t.IsResolved:
		return unresolveMutation, vars, nil
	default:
		return "", nil, ErrReviewForbidden
	}
}

func (b githubBranch) apply(ctx context.Context, t *GitHubReviewThread, a GitHubReviewAction) (reviewReceipt, error) {
	operation, vars, err := t.mutation(a)
	if err != nil {
		return reviewReceipt{}, err
	}
	var receipt reviewReceipt
	if err := b.query(ctx, operation, vars, &receipt); err != nil {
		return reviewReceipt{}, ErrReviewUnconfirmed
	}
	if operation == replyMutation && receipt.Result.Comment.ID != "" {
		return receipt, nil
	}
	if operation != replyMutation && receipt.Result.Thread.ID == t.ID && receipt.Result.Thread.IsResolved == (a.Action == ActionResolve) {
		return receipt, nil
	}
	return reviewReceipt{}, ErrReviewUnconfirmed
}

func (r *GitHubReview) confirms(previous *GitHubReview, a GitHubReviewAction, receipt reviewReceipt) bool {
	if r.Status.Number != previous.Status.Number || r.Viewer != previous.Viewer || r.Head != previous.Head || r.Repository != previous.Repository {
		return false
	}
	for i := range r.Threads {
		t := &r.Threads[i]
		if t.ID != a.ThreadID {
			continue
		}
		if a.Action != ActionReply {
			return t.IsResolved == receipt.Result.Thread.IsResolved
		}
		return slices.ContainsFunc(t.Comments.Nodes, func(c GitHubReviewComment) bool {
			return c.ID == receipt.Result.Comment.ID && c.Author.Login == r.Viewer
		})
	}
	return false
}

func (b githubBranch) current(ctx context.Context, projectDir string) bool {
	current, err := githubCheckout(ctx, projectDir, b.dir)
	return err == nil && current == b
}

func ReviewGitHubPR(ctx context.Context, projectDir, dir string, a GitHubReviewAction) (GitHubReview, error) {
	if a.CommitSHA != "" && a.Action != ActionFiles {
		return GitHubReview{}, ErrReviewForbidden
	}
	b, err := githubCheckout(ctx, projectDir, dir)
	if err != nil {
		return GitHubReview{}, err
	}
	result, err := b.read(ctx)
	if err != nil {
		return GitHubReview{}, err
	}
	if a.Action == ActionFiles {
		result, err = b.fileChanges(ctx, result, a)
		if err != nil {
			return GitHubReview{}, err
		}
	}
	if !b.current(ctx, projectDir) {
		return GitHubReview{}, ErrReviewChanged
	}
	if a.Action == ActionLoad || a.Action == ActionFiles {
		return result, nil
	}
	return b.postDiscussion(ctx, projectDir, result, a)
}

func (b githubBranch) postDiscussion(ctx context.Context, projectDir string, result GitHubReview, a GitHubReviewAction) (GitHubReview, error) {
	thread, err := result.target(a)
	if err != nil {
		return GitHubReview{}, err
	}
	receipt, err := b.apply(ctx, thread, a)
	if err != nil {
		return GitHubReview{}, err
	}
	fresh, err := b.read(ctx)
	if err != nil || !fresh.confirms(&result, a, receipt) || !b.current(ctx, projectDir) {
		return GitHubReview{}, ErrReviewUnconfirmed
	}
	return fresh, nil
}
