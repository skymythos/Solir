package pullrequest

import (
	"cmp"
	"slices"
	"strings"
)

const (
	reviewApproved         = "APPROVED"
	reviewChangesRequested = "CHANGES_REQUESTED"
	reviewDismissed        = "DISMISSED"
)

type GitHubReviewer struct {
	Name  string
	State string
}

type GitHubReviewEvent struct {
	ID, Kind, Author, CreatedAt, URL, Subject string
	IsBot                                     bool
}

type reviewerTarget struct {
	Login string
	Slug  string
}

type requestedReview struct {
	RequestedReviewer reviewerTarget
}

type reviewTimelineItem struct {
	ID, Kind, CreatedAt, URL string
	Actor                    reviewUser
	RequestedReviewer        reviewerTarget
	Commit                   struct {
		MessageHeadline, CommittedDate string
		Author                         struct {
			Name string
			User reviewUser
		}
	}
}

func (actor reviewUser) IsBot() bool {
	return actor.Type == "Bot" || strings.HasSuffix(actor.Login, "[bot]")
}

func (r reviewerTarget) name() string {
	return cmp.Or(r.Login, r.Slug)
}

func (p *pullRequest) reviewers() []GitHubReviewer {
	var reviewers []GitHubReviewer
	seen := make(map[string]bool)
	appendReviewer := func(name, state string) {
		if name == "" || seen[name] {
			return
		}
		seen[name] = true
		reviewers = append(reviewers, GitHubReviewer{Name: name, State: state})
	}
	for _, request := range p.ReviewRequests.Nodes {
		appendReviewer(request.RequestedReviewer.name(), "REQUESTED")
	}
	for _, response := range p.LatestReviews.Nodes {
		appendReviewer(response.Author.Login, response.State)
	}
	return reviewers
}

func (t *reviewTimelineItem) event() GitHubReviewEvent {
	event := GitHubReviewEvent{ID: t.ID, Kind: t.Kind, Author: t.Actor.Login, CreatedAt: t.CreatedAt, URL: t.URL, IsBot: t.Actor.IsBot()}
	switch t.Kind {
	case "PullRequestCommit":
		event.Subject = t.Commit.MessageHeadline
		event.Author = cmp.Or(t.Commit.Author.User.Login, t.Commit.Author.Name)
		event.CreatedAt = t.Commit.CommittedDate
		event.IsBot = t.Commit.Author.User.IsBot()
	case "ReviewRequestedEvent":
		event.Subject = t.RequestedReviewer.name()
	}
	return event
}

func (p *pullRequest) events() []GitHubReviewEvent {
	var events []GitHubReviewEvent
	for i := range p.TimelineItems.Nodes {
		item := &p.TimelineItems.Nodes[i]
		if item.ID != "" {
			events = append(events, item.event())
		}
	}
	for _, review := range p.Reviews.Nodes {
		if review.State != reviewApproved && review.State != reviewChangesRequested && review.State != reviewDismissed {
			continue
		}
		events = append(events, GitHubReviewEvent{ID: review.ID, Kind: review.State, Author: review.Author.Login, IsBot: review.Author.IsBot(), CreatedAt: review.CreatedAt, URL: review.URL})
	}
	slices.SortStableFunc(events, func(a, b GitHubReviewEvent) int { return strings.Compare(a.CreatedAt, b.CreatedAt) })
	return events
}

func (p *pullRequest) partial() bool {
	return p.Comments.partial() || p.Reviews.partial() || p.TimelineItems.partial() || p.LatestReviews.partial() || p.ReviewRequests.partial() || p.Files.partial()
}

func (r reviewList[T]) partial() bool {
	return len(r.Nodes) < r.TotalCount
}
