package projects

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

var (
	githubRemote         = regexp.MustCompile(`^(?:git@github\.com:|https://github\.com/|ssh://git@github\.com/)([a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+)$`)
	ErrReviewChanged     = errors.New("the pull request has changed")
	ErrReviewUnconfirmed = errors.New("refresh this pull request before trying again")
	ErrReviewForbidden   = errors.New("this discussion cannot be updated")
)

type GitHubReview struct {
	Commits     []GitHubReviewCommit
	CommitSHA   string
	FilesLoaded bool
	Status      GitHubPRStatus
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
	origin, err := RunGit(ctx, projectDir, "remote", "get-url", "origin")
	if err != nil {
		return githubBranch{}, errors.New("GitHub origin required")
	}
	parts := githubRemote.FindStringSubmatch(strings.TrimSuffix(strings.TrimSpace(origin), ".git"))
	if len(parts) != 2 || strings.Contains(parts[1], "..") {
		return githubBranch{}, errors.New("unsupported GitHub remote")
	}
	branch, err := RunGit(ctx, dir, "symbolic-ref", "--short", "HEAD")
	if err != nil {
		return githubBranch{}, errors.New("switch to a branch to view its pull request")
	}
	bin, err := ghLookPath("gh")
	if err != nil {
		return githubBranch{}, errors.New("gh CLI not found in PATH")
	}
	return githubBranch{dir: dir, bin: bin, repo: parts[1], branch: strings.TrimSpace(branch)}, nil
}

func (b githubBranch) status(ctx context.Context) (GitHubPRStatus, error) {
	out, stderr, err := ghExecFn(ctx, b.bin, b.dir, "pr", "view", "--repo", "github.com/"+b.repo, "--json", "number,title,state,url,headRefName,headRefOid,baseRefName,baseRefOid,mergeable,reviewDecision,isDraft,statusCheckRollup", "--", b.branch)
	if err != nil {
		if strings.Contains(strings.ToLower(stderr), "no pull requests found") {
			return GitHubPRStatus{GHAvailable: true, HeadBranch: b.branch}, nil
		}
		return GitHubPRStatus{}, errors.New("verify GitHub CLI access to this repository")
	}
	return parseGHPRViewJSON(out)
}

func (b githubBranch) matches(pr *pullRequest, repo string, st GitHubPRStatus) bool {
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
	for page := range 5 {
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
		if page == 4 {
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

func initialReview(status GitHubPRStatus, data *reviewData) GitHubReview {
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
	if r.Status.State != "OPEN" || a.ThreadID == "" {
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
	case a.Action == "reply" && t.ViewerCanReply && a.Body != "" && len(a.Body) <= 65536:
		vars["body"] = a.Body
		return replyMutation, vars, nil
	case a.Action == "resolve" && t.ViewerCanResolve && !t.IsResolved:
		return resolveMutation, vars, nil
	case a.Action == "reopen" && t.ViewerCanUnresolve && t.IsResolved:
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
	if operation != replyMutation && receipt.Result.Thread.ID == t.ID && receipt.Result.Thread.IsResolved == (a.Action == "resolve") {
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
		if a.Action != "reply" {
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
	if a.CommitSHA != "" && a.Action != "files" {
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
	if a.Action == "files" {
		result, err = b.fileChanges(ctx, result, a)
		if err != nil {
			return GitHubReview{}, err
		}
	}
	if !b.current(ctx, projectDir) {
		return GitHubReview{}, ErrReviewChanged
	}
	if a.Action == "load" || a.Action == "files" {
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
