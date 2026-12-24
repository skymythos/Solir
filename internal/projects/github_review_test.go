package projects

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

type reviewFixture struct {
	data   reviewData
	writes int
	fail   bool
}

func (f *reviewFixture) api(_ context.Context, _, _ string, input []byte) ([]byte, error) {
	var in struct {
		Query     string
		Variables map[string]any
	}
	if err := json.Unmarshal(input, &in); err != nil {
		return nil, err
	}
	if in.Query == reviewQuery {
		return json.Marshal(map[string]any{"data": f.data})
	}
	f.writes++
	if f.fail {
		return nil, errors.New("connection interrupted")
	}
	if in.Variables["id"] != "thread" {
		return nil, errors.New("unexpected target")
	}
	thread := &f.data.Repository.PullRequest.ReviewThreads.Nodes[0]
	var receipt reviewReceipt
	switch in.Query {
	case replyMutation:
		if in.Variables["body"] != "line\n--flag" {
			return nil, errors.New("missing reply")
		}
		receipt.Result.Comment.ID = "C1"
		thread.Comments.Nodes = append(thread.Comments.Nodes, GitHubReviewComment{ID: "C1", Author: f.data.Viewer})
	case resolveMutation, unresolveMutation:
		thread.IsResolved = in.Query == resolveMutation
		receipt.Result.Thread.ID = "thread"
		receipt.Result.Thread.IsResolved = thread.IsResolved
	default:
		return nil, errors.New("unexpected operation")
	}
	return json.Marshal(map[string]any{"data": receipt})
}

func prepareReviewFixture(t *testing.T) (string, *reviewFixture) {
	t.Helper()
	dir := baselineRepo(t)
	runWorktreeTestGit(t, dir, "remote", "add", "origin", "git@github.com:example/repo.git")
	runWorktreeTestGit(t, dir, "switch", "-c", "feature")
	stubGHCLI(t, func(string) (string, error) { return "test-gh", nil }, func(_ context.Context, _, _ string, args ...string) (string, string, error) {
		if !strings.Contains(strings.Join(args, " "), "pr view --repo github.com/example/repo") || args[len(args)-1] != "feature" {
			t.Fatalf("unbound query %v", args)
		}
		return `{"number":42,"state":"OPEN","url":"https://github.com/example/repo/pull/42","headRefName":"feature","headRefOid":"abc"}`, "", nil
	})
	f := &reviewFixture{}
	f.data.Viewer.Login = "me"
	f.data.Repository.NameWithOwner = "example/repo"
	pr := &f.data.Repository.PullRequest
	pr.Number = 42
	pr.ID = "PR1"
	pr.State = "OPEN"
	pr.HeadRefOid = "abc"
	pr.HeadRefName = "feature"
	pr.HeadRepository.NameWithOwner = "example/repo"
	pr.URL = "https://github.com/example/repo/pull/42"
	pr.ReviewThreads.Nodes = []GitHubReviewThread{{ID: "thread", ViewerCanReply: true, ViewerCanResolve: true, ViewerCanUnresolve: true}}
	prev := githubAPI
	githubAPI = f.api
	t.Cleanup(func() { githubAPI = prev })
	return dir, f
}

func TestGitHubReviewManualTransitions(t *testing.T) {
	dir, f := prepareReviewFixture(t)
	current, err := ReviewGitHubPR(t.Context(), dir, dir, GitHubReviewAction{Action: "load"})
	if err != nil || current.Viewer != "me" || f.writes != 0 {
		t.Fatalf("load: %v %#v", err, current)
	}
	for i, op := range []string{"reply", "resolve", "reopen"} {
		a := GitHubReviewAction{Action: op, Number: 42, Revision: current.Revision, ThreadID: "thread"}
		if op == "reply" {
			a.Body = "line\n--flag"
		}
		fresh, err := ReviewGitHubPR(t.Context(), dir, dir, a)
		if err != nil || fresh.Revision == current.Revision || f.writes != i+1 {
			t.Fatalf("%s: %v", op, err)
		}
		if _, err := ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewChanged) || f.writes != i+1 {
			t.Fatalf("stale request repeated: %s %v", op, err)
		}
		current = fresh
	}
}

func TestGitHubReviewAuthorityAndLostReceipt(t *testing.T) {
	dir, f := prepareReviewFixture(t)
	current, err := ReviewGitHubPR(t.Context(), dir, dir, GitHubReviewAction{Action: "load"})
	if err != nil {
		t.Fatal(err)
	}
	a := GitHubReviewAction{Action: "reply", Number: 42, Revision: current.Revision, ThreadID: "thread", Body: "line\n--flag"}
	f.data.Viewer.Login = "other"
	if _, err = ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewChanged) {
		t.Fatal(err)
	}
	f.data.Viewer.Login = "me"
	f.data.Repository.PullRequest.HeadRefOid = "def"
	if _, err = ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewChanged) {
		t.Fatal(err)
	}
	f.data.Repository.PullRequest.HeadRefOid = "abc"
	a.ThreadID = "other"
	if _, err = ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewChanged) {
		t.Fatal(err)
	}
	a.ThreadID = "thread"
	f.fail = true
	if _, err = ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewUnconfirmed) || f.writes != 1 {
		t.Fatalf("unexpected writes %d: %v", f.writes, err)
	}
}

func TestReviewBindsProjectOriginAndIsolatedBranch(t *testing.T) {
	root, fixture := prepareReviewFixture(t)
	runWorktreeTestGit(t, root, "switch", "-c", "unrelated")
	copyDir := baselineRepo(t)
	runWorktreeTestGit(t, copyDir, "switch", "-c", "feature")
	current, err := ReviewGitHubPR(t.Context(), root, copyDir, GitHubReviewAction{Action: "load"})
	if err != nil || current.Repository != "example/repo" {
		t.Fatalf("read isolated branch: %v", err)
	}
	runWorktreeTestGit(t, copyDir, "remote", "add", "origin", "https://github.com/example/another.git")
	action := GitHubReviewAction{Action: "resolve", Number: 42, Revision: current.Revision, ThreadID: "thread"}
	if _, err := ReviewGitHubPR(t.Context(), root, copyDir, action); err != nil || fixture.writes != 1 {
		t.Fatal(err)
	}
	runWorktreeTestGit(t, root, "remote", "remove", "origin")
	if _, err := ReviewGitHubPR(t.Context(), root, copyDir, action); err == nil || fixture.writes != 1 {
		t.Fatalf("trusted an unrelated origin: %v", err)
	}
}

func TestGitHubReviewConfirmationNeedsItsActorHeadAndReceipt(t *testing.T) {
	for _, change := range []string{"viewer", "head", "missing", "author", "thread"} {
		t.Run(change, func(t *testing.T) {
			dir, f := prepareReviewFixture(t)
			current, err := ReviewGitHubPR(t.Context(), dir, dir, GitHubReviewAction{Action: "load"})
			if err != nil {
				t.Fatal(err)
			}
			githubAPI = func(ctx context.Context, bin, dir string, input []byte) ([]byte, error) {
				raw, err := f.api(ctx, bin, dir, input)
				if f.writes == 1 && strings.Contains(string(input), "mutation") {
					f.changeAfterPosting(change)
				}
				return raw, err
			}
			a := GitHubReviewAction{Action: "reply", Number: 42, Revision: current.Revision, ThreadID: "thread", Body: "line\n--flag"}
			_, err = ReviewGitHubPR(t.Context(), dir, dir, a)
			if !errors.Is(err, ErrReviewUnconfirmed) || f.writes != 1 {
				t.Fatalf("unconfirmed reply: %v, writes %d", err, f.writes)
			}
		})
	}
}

func (f *reviewFixture) changeAfterPosting(change string) {
	pr := &f.data.Repository.PullRequest
	thread := &pr.ReviewThreads.Nodes[0]
	switch change {
	case "viewer":
		f.data.Viewer.Login = "another"
	case "head":
		pr.HeadRefOid = "def"
	case "missing":
		thread.Comments.Nodes = nil
	case "author":
		thread.Comments.Nodes[0].Author.Login = "another"
	case "thread":
		thread.ID = "changed"
	}
}

func TestGitHubReviewRootAndTail(t *testing.T) {
	var thread GitHubReviewThread
	root := GitHubReviewComment{ID: "root", DiffHunk: "line"}
	thread.Root.Nodes = []GitHubReviewComment{root}
	thread.Comments.Nodes = []GitHubReviewComment{{ID: "tail"}}
	thread.includeRoot()
	if len(thread.Comments.Nodes) != 2 || thread.Comments.Nodes[0] != root || thread.Comments.Nodes[1].ID != "tail" {
		t.Fatal(thread.Comments.Nodes)
	}
	thread.Root.Nodes = []GitHubReviewComment{root}
	thread.includeRoot()
	if len(thread.Comments.Nodes) != 2 || thread.Comments.Nodes[0] != root {
		t.Fatal(thread.Comments.Nodes)
	}
}
