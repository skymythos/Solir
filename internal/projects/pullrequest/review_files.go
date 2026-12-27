package pullrequest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/projects"
)

const (
	maxPatchBytes = 256 << 10
	maxPatchLines = 2000
)

type pullFilePatch struct {
	Filename             string
	Previous             string `json:"previous_filename"`
	Status               string
	Additions, Deletions int
	Patch                string
}

func (b githubBranch) fileChanges(ctx context.Context, snapshot GitHubReview, action GitHubReviewAction) (GitHubReview, error) {
	if action.Number != snapshot.Status.Number || !snapshot.Status.HasPR || action.Revision == "" || action.Revision != snapshot.Revision {
		return GitHubReview{}, ErrReviewChanged
	}
	if action.CommitSHA != "" {
		return b.commitChanges(ctx, snapshot, action.CommitSHA)
	}
	endpoint := fmt.Sprintf("repos/%s/pulls/%d/files?per_page=100", b.repo, action.Number)
	out, err := b.cli.Fetch(ctx, b.dir, endpoint)
	if err != nil {
		return GitHubReview{}, errors.New("unable to load pull request changes")
	}
	var patches []pullFilePatch
	if err := json.Unmarshal([]byte(out), &patches); err != nil {
		return GitHubReview{}, errors.New("invalid file list from GitHub")
	}
	fresh, err := b.status(ctx)
	if err != nil || !sameComparison(snapshot.Status, fresh) {
		return GitHubReview{}, ErrReviewChanged
	}
	if err := snapshot.bindPatches(patches); err != nil {
		return GitHubReview{}, err
	}
	return snapshot, nil
}

func sameComparison(a, b projects.GitHubPRStatus) bool {
	return b.HasPR && a.Number == b.Number && a.URL == b.URL && a.State == b.State &&
		a.HeadOID == b.HeadOID && a.BaseOID == b.BaseOID && a.HeadBranch == b.HeadBranch && a.BaseBranch == b.BaseBranch
}

func (r *GitHubReview) bindPatches(patches []pullFilePatch) error {
	byPath := make(map[string]pullFilePatch, len(patches))
	for _, p := range patches {
		if _, ok := byPath[p.Filename]; ok || p.Filename == "" {
			return ErrReviewChanged
		}
		byPath[p.Filename] = p
	}
	remaining := 3 << 20
	for i := range r.Files {
		file := &r.Files[i]
		p, ok := byPath[file.Path]
		if !ok || p.Additions != file.Additions || p.Deletions != file.Deletions {
			return ErrReviewChanged
		}
		file.PreviousPath = p.Previous
		file.Change = p.Status
		if len(p.Patch) > remaining || len(p.Patch) > maxPatchBytes || strings.Count(p.Patch, "\n") >= maxPatchLines {
			continue
		}
		file.Patch = p.Patch
		remaining -= len(p.Patch)
	}
	r.FilesLoaded = true
	return nil
}
