package pullrequest

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/projects"
)

const (
	maxCommitResponseBytes = 16 << 20
	commitFileLimit        = 300
)

type GitHubReviewCommit struct {
	SHA       string
	ParentSHA string
	Title     string
}
type reviewCommitNode struct {
	Commit struct {
		OID             string
		MessageHeadline string
		Parents         reviewList[reviewParent]
	}
}
type reviewParent struct{ OID string }

func (p *pullRequest) versions() []GitHubReviewCommit {
	rows := make([]GitHubReviewCommit, 0, len(p.Commits.Nodes))
	seen := make(map[string]bool)
	for _, item := range p.Commits.Nodes {
		c := item.Commit
		if !projects.IsValidGitHexSHA(c.OID) || seen[c.OID] {
			continue
		}
		seen[c.OID] = true
		version := GitHubReviewCommit{SHA: c.OID, Title: c.MessageHeadline}
		if parents := c.Parents.Nodes; len(parents) > 0 && projects.IsValidGitHexSHA(parents[0].OID) {
			version.ParentSHA = parents[0].OID
		}
		rows = append(rows, version)
	}
	return rows
}

func (r *GitHubReview) parent(sha string) string {
	for _, c := range r.Commits {
		if c.SHA == sha {
			return c.ParentSHA
		}
	}
	return ""
}

type githubCommitDelta struct {
	SHA     string
	Parents []struct{ SHA string }
	Files   []pullFilePatch
}

func (b githubBranch) commitChanges(ctx context.Context, snapshot GitHubReview, sha string) (GitHubReview, error) {
	parent := snapshot.parent(sha)
	if !projects.IsValidGitHexSHA(sha) || !projects.IsValidGitHexSHA(parent) {
		return GitHubReview{}, ErrReviewForbidden
	}
	endpoint := "repos/" + b.repo + "/commits/" + sha
	body, err := b.cli.Fetch(ctx, b.dir, endpoint)
	if err != nil || len(body) > maxCommitResponseBytes {
		return GitHubReview{}, errors.New("unable to read the recorded commit")
	}
	var delta githubCommitDelta
	if err := json.Unmarshal([]byte(body), &delta); err != nil || !delta.matches(sha, parent) {
		return GitHubReview{}, ErrReviewChanged
	}
	fresh, err := b.status(ctx)
	if err != nil || !sameComparison(snapshot.Status, fresh) {
		return GitHubReview{}, ErrReviewChanged
	}
	if err := snapshot.applyCommit(&delta); err != nil {
		return GitHubReview{}, err
	}
	return snapshot, nil
}

func (d *githubCommitDelta) matches(sha, parent string) bool {
	return d.Files != nil && d.SHA == sha && len(d.Parents) > 0 && d.Parents[0].SHA == parent
}

func (r *GitHubReview) applyCommit(delta *githubCommitDelta) error {
	r.CommitSHA = delta.SHA
	r.Threads = nil
	r.Files = nil
	r.Partial = len(delta.Files) >= commitFileLimit
	if len(delta.Files) > commitFileLimit {
		delta.Files = delta.Files[:commitFileLimit]
	}
	for _, p := range delta.Files {
		if strings.ContainsAny(p.Filename, "\r\n\x00") || p.Additions < 0 || p.Deletions < 0 {
			return ErrReviewChanged
		}
		r.Files = append(r.Files, GitHubReviewFile{Path: p.Filename, Additions: p.Additions, Deletions: p.Deletions})
	}
	return r.bindPatches(delta.Files)
}
