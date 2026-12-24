package projects

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
)

func TestGitHubReviewFilesRequireOneStableComparison(t *testing.T) {
	dir, f := prepareReviewFixture(t)
	f.data.Repository.PullRequest.Files.Nodes = []GitHubReviewFile{{Path: "docs/plan.md", Additions: 1, Deletions: 1}}
	snapshot, err := ReviewGitHubPR(t.Context(), dir, dir, GitHubReviewAction{Action: "load"})
	if err != nil {
		t.Fatal(err)
	}
	previous := ghExecFn
	reads := 0
	ghExecFn = func(ctx context.Context, bin, path string, args ...string) (string, string, error) {
		if args[0] != "api" {
			result, stderr, err := previous(ctx, bin, path, args...)
			if reads == 2 {
				result = strings.Replace(result, "abc", "def", 1)
			}
			return result, stderr, err
		}
		if !slices.Equal(args, []string{"api", "--hostname", "github.com", "--method", "GET", "repos/example/repo/pulls/42/files?per_page=100"}) {
			t.Fatalf("unexpected route %v", args)
		}
		reads++
		return `[{"filename":"docs/plan.md","status":"renamed","previous_filename":"plan.md","additions":1,"deletions":1,"patch":"@@ -1 +1 @@\n-a\n+b"}]`, "", nil
	}
	a := GitHubReviewAction{Action: "files", Number: 42, Revision: "stale"}
	if _, err := ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewChanged) || reads != 0 {
		t.Fatal(err)
	}
	a.Revision = snapshot.Revision
	fresh, err := ReviewGitHubPR(t.Context(), dir, dir, a)
	if err != nil || !fresh.FilesLoaded || fresh.Files[0].PreviousPath != "plan.md" || !strings.Contains(fresh.Files[0].Patch, "+b") {
		t.Fatal(err)
	}
	if _, err = ReviewGitHubPR(t.Context(), dir, dir, a); !errors.Is(err, ErrReviewChanged) || reads != 2 || f.writes != 0 {
		t.Fatalf("unstable files: %v, %d, %d", err, reads, f.writes)
	}
}

func TestGitHubReviewFileLimits(t *testing.T) {
	r := GitHubReview{Files: []GitHubReviewFile{{Path: "file", Additions: 1}}}
	patch := pullFilePatch{Filename: "file", Additions: 2}
	if err := r.bindPatches([]pullFilePatch{patch}); !errors.Is(err, ErrReviewChanged) {
		t.Fatal(err)
	}
	patch.Additions = 1
	if err := r.bindPatches([]pullFilePatch{patch, patch}); !errors.Is(err, ErrReviewChanged) {
		t.Fatal(err)
	}
	patch.Patch = strings.Repeat("x\n", 2100)
	if err := r.bindPatches([]pullFilePatch{patch}); err != nil || r.Files[0].Patch != "" || !r.FilesLoaded {
		t.Fatal(err)
	}
}
