package pullrequest

import (
	"context"
	"encoding/json"
	"errors"
)

const reviewQuery = `query($owner:String!,$name:String!,$number:Int!,$after:String,$details:Boolean!){
 viewer{login}
 repository(owner:$owner,name:$name){
 nameWithOwner
 pullRequest(number:$number){
 id number headRefOid baseRefOid headRefName headRepository{nameWithOwner} url author{login} body state createdAt updatedAt
 comments(last:50) @include(if:$details){totalCount nodes{id author{...ReviewActor} body createdAt url}}
 reviews(last:50) @include(if:$details){totalCount nodes{id author{...ReviewActor} body state createdAt url}}
 latestReviews(first:50) @include(if:$details){totalCount nodes{author{login} state}}
 reviewRequests(first:50) @include(if:$details){totalCount nodes{requestedReviewer{...Reviewer}}}
 commits(last:100) @include(if:$details){totalCount nodes{commit{oid messageHeadline parents(first:1){nodes{oid}}}}}
 files(first:100) @include(if:$details){totalCount nodes{path additions deletions}}
 timelineItems(last:60,itemTypes:[PULL_REQUEST_COMMIT MERGED_EVENT CLOSED_EVENT REOPENED_EVENT READY_FOR_REVIEW_EVENT CONVERT_TO_DRAFT_EVENT HEAD_REF_FORCE_PUSHED_EVENT REVIEW_REQUESTED_EVENT]) @include(if:$details){
 totalCount
 nodes{
 kind:__typename
 ... on PullRequestCommit{id url commit{messageHeadline committedDate author{name user{login}}}}
 ... on MergedEvent{id actor{...ReviewActor} createdAt}
 ... on ClosedEvent{id actor{...ReviewActor} createdAt}
 ... on ReopenedEvent{id actor{...ReviewActor} createdAt}
 ... on ReadyForReviewEvent{id actor{...ReviewActor} createdAt}
 ... on ConvertToDraftEvent{id actor{...ReviewActor} createdAt}
 ... on HeadRefForcePushedEvent{id actor{...ReviewActor} createdAt}
 ... on ReviewRequestedEvent{id actor{...ReviewActor} createdAt requestedReviewer{...Reviewer}}
 }
 }
 reviewThreads(first:30,after:$after){
 pageInfo{hasNextPage endCursor}
 nodes{id path line originalLine diffSide isResolved isOutdated viewerCanResolve viewerCanUnresolve viewerCanReply
 root:comments(first:1){nodes{id author{...ReviewActor} body createdAt url diffHunk}}
 comments(last:20){totalCount nodes{id author{...ReviewActor} body createdAt url}}
 }
 }
 }
 }
}
fragment ReviewActor on Actor{login type:__typename}
fragment Reviewer on RequestedReviewer{
 ... on Actor{login}
 ... on Team{slug}
 ... on EnterpriseTeam{slug}
}`

const replyMutation = `mutation($id:ID!,$body:String!){result:addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}`
const resolveMutation = `mutation($id:ID!){result:resolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}`
const unresolveMutation = `mutation($id:ID!){result:unresolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}`

type reviewUser struct{ Login, Type string }
type GitHubReviewComment struct {
	ID        string
	Author    reviewUser
	Body      string
	CreatedAt string
	URL       string
	DiffHunk  string
	State     string
}
type GitHubReviewFile struct {
	Patch, PreviousPath, Change string
	Path                        string
	Additions                   int
	Deletions                   int
}
type reviewList[T any] struct {
	TotalCount int
	Nodes      []T
	PageInfo   struct {
		HasNextPage bool
		EndCursor   string
	}
}

type GitHubReviewThread struct {
	DiffSide           string
	ID                 string
	Path               string
	Line               int
	OriginalLine       int
	IsResolved         bool
	IsOutdated         bool
	ViewerCanResolve   bool
	ViewerCanUnresolve bool
	ViewerCanReply     bool
	Root               reviewList[GitHubReviewComment]
	Comments           reviewList[GitHubReviewComment]
}

func (t *GitHubReviewThread) includeRoot() {
	if len(t.Root.Nodes) == 0 {
		return
	}
	first := t.Root.Nodes[0]
	t.Root = reviewList[GitHubReviewComment]{}
	if len(t.Comments.Nodes) > 0 && t.Comments.Nodes[0].ID == first.ID {
		t.Comments.Nodes[0] = first
		return
	}
	t.Comments.Nodes = append([]GitHubReviewComment{first}, t.Comments.Nodes...)
}

type pullRequest struct {
	BaseRefOid     string
	ID             string
	Number         int
	HeadRefOid     string
	HeadRefName    string
	HeadRepository struct{ NameWithOwner string }
	URL            string
	State          string
	UpdatedAt      string
	CreatedAt      string
	ReviewRequests reviewList[requestedReview]
	LatestReviews  reviewList[GitHubReviewComment]
	TimelineItems  reviewList[reviewTimelineItem]
	Author         reviewUser
	Body           string
	Comments       reviewList[GitHubReviewComment]
	Reviews        reviewList[GitHubReviewComment]
	Commits        reviewList[reviewCommitNode]
	Files          reviewList[GitHubReviewFile]
	ReviewThreads  reviewList[GitHubReviewThread]
}
type reviewData struct {
	Viewer     reviewUser
	Repository struct {
		NameWithOwner string
		PullRequest   pullRequest
	}
}
type reviewReceipt struct {
	Result struct {
		Comment struct{ ID string }
		Thread  struct {
			ID         string
			IsResolved bool
		}
	}
}
type githubBranch struct {
	cli    reviewClient
	dir    string
	repo   string
	branch string
}

func (b githubBranch) query(ctx context.Context, operation string, vars map[string]any, result any) error {
	raw, err := json.Marshal(map[string]any{"query": operation, "variables": vars})
	if err != nil {
		return err
	}
	response, err := b.cli.GraphQL(ctx, b.dir, raw)
	if err != nil {
		return errors.New("GitHub did not confirm the request")
	}
	envelope := struct {
		Data   any               `json:"data"`
		Errors []json.RawMessage `json:"errors"`
	}{Data: result}
	if err := json.Unmarshal(response, &envelope); err != nil {
		return errors.New("invalid response from GitHub")
	}
	if len(envelope.Errors) > 0 || envelope.Data == nil {
		return errors.New("unable to load this pull request with the current GitHub account")
	}
	return nil
}
