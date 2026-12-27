package pullrequest

import (
	"errors"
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
	reads := 0
	f.fetch = func(endpoint string) string {
		if endpoint != "repos/example/repo/pulls/42/files?per_page=100" {
			t.Fatalf("unexpected route %v", endpoint)
		}
		reads++
		if reads == 2 {
			f.head = "def"
		}
		return `[{"filename":"docs/plan.md","status":"renamed","previous_filename":"plan.md","additions":1,"deletions":1,"patch":"@@ -1 +1 @@\n-a\n+b"}]`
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
