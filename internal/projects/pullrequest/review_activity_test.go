package pullrequest

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func TestGitHubReviewActivity(t *testing.T) {
	var data reviewData
	const payload = `{"repository":{"pullRequest":{
 "createdAt":"2026-02-10",
 "reviews":{"nodes":[{"id":"review1","body":"","state":"APPROVED","createdAt":"2026-02-12","author":{"login":"amy"}}]},
 "latestReviews":{"nodes":[{"author":{"login":"amy"},"state":"APPROVED"},{"author":{"login":"ed"},"state":"COMMENTED"}]},
 "reviewRequests":{"nodes":[{"requestedReviewer":{"login":"ed"}},{"requestedReviewer":{"slug":"maintainers"}}]},
 "timelineItems":{"totalCount":4,"nodes":[
 {"kind":"PullRequestCommit","id":"C1","commit":{"committedDate":"2026-02-11","messageHeadline":"Revise title","author":{"name":"Eve"}}},
 {"kind":"ReviewRequestedEvent","id":"E1","actor":{"type":"Bot","login":"checks"},"createdAt":"2026-02-13","requestedReviewer":{"slug":"maintainers"}}
 ]}
 }}}`
	if err := json.Unmarshal([]byte(payload), &data); err != nil {
		t.Fatal(err)
	}
	result := initialReview(projects.GitHubPRStatus{}, &data)
	expect := []GitHubReviewer{{"ed", "REQUESTED"}, {"maintainers", "REQUESTED"}, {"amy", "APPROVED"}}
	if !slices.Equal(result.Reviewers, expect) || !result.Partial || len(result.Comments) != 0 || result.CreatedAt != "2026-02-10" {
		t.Fatalf("review summary: %#v", result)
	}
	want := []GitHubReviewEvent{
		{ID: "C1", Kind: "PullRequestCommit", Author: "Eve", CreatedAt: "2026-02-11", Subject: "Revise title"},
		{ID: "review1", Kind: "APPROVED", Author: "amy", CreatedAt: "2026-02-12"},
		{ID: "E1", Kind: "ReviewRequestedEvent", Author: "checks", IsBot: true, CreatedAt: "2026-02-13", Subject: "maintainers"},
	}
	if !slices.Equal(result.Events, want) {
		t.Fatalf("activity: %#v", result.Events)
	}
}
