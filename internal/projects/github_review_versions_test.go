package projects

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestGitHubReviewCommitUsesOnlyRecordedVersions(t *testing.T) {
	dir, f := prepareReviewFixture(t)
	sha, parent := strings.Repeat("a", 40), strings.Repeat("b", 40)
	var item reviewCommitNode
	item.Commit.OID = sha
	item.Commit.MessageHeadline = "Earlier"
	item.Commit.Parents.Nodes = []reviewParent{{OID: parent}}
	f.data.Repository.PullRequest.Commits.Nodes = []reviewCommitNode{item}
	snapshot, err := ReviewGitHubPR(t.Context(), dir, dir, GitHubReviewAction{Action: "load"})
	if err != nil || len(snapshot.Commits) != 1 || snapshot.Commits[0].ParentSHA != parent {
		t.Fatalf("versions: %v", err)
	}
	previous := ghExecFn
	reads := 0
	ghExecFn = func(ctx context.Context, bin, path string, args ...string) (string, string, error) {
		if args[0] != "api" {
			return previous(ctx, bin, path, args...)
		}
		if !slices.Equal(args, []string{"api", "--hostname", "github.com", "--method", "GET", "repos/example/repo/commits/" + sha}) {
			t.Fatalf("unexpected route %v", args)
		}
		reads++
		return fmt.Sprintf(`{"sha":"%s","parents":[{"sha":"%s"}],"files":[{"filename":"a.md","patch":"+first","status":"modified","additions":1}]}`, sha, parent), "", nil
	}
	a := GitHubReviewAction{Action: "files", Number: 42, Revision: snapshot.Revision, CommitSHA: sha}
	review, err := ReviewGitHubPR(t.Context(), dir, dir, a)
	if err != nil || len(review.Files) != 1 || review.Files[0].Patch != "+first" || len(review.Threads) != 0 || review.CommitSHA != sha {
		t.Fatalf("commit: %v", err)
	}
	parent = strings.Repeat("c", 40)
	if _, err = ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewChanged) {
		t.Fatalf("changed parent: %v", err)
	}
	a.CommitSHA = parent
	if _, err = ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewForbidden) {
		t.Fatalf("unlisted SHA: %v", err)
	}
	a.Action = "resolve"
	a.ThreadID = "thread"
	if _, err = ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewForbidden) || reads != 2 || f.writes != 0 {
		t.Fatalf("historical action: %v", err)
	}
}
