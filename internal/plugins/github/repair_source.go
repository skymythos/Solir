package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	RepairCheck      = "check"
	RepairReview     = "review"
	checkFailedState = "FAILURE"
	checkErrorState  = "ERROR"
)

const repairQuery = `query SolirRepair($owner:String!, $repo:String!, $num:Int!) {
  repository(owner:$owner, name:$repo) {
    pullRequest(number:$num) {
      url state merged headRefOid isDraft isInMergeQueue isCrossRepository autoMergeRequest { enabledAt }
` + prCommitChecks + `
      reviewThreads(first:50) {
        pageInfo { hasNextPage }
        nodes {
          id isResolved isOutdated path
          comments(last:1) {
            nodes { id body publishedAt author { __typename login } commit { oid } originalCommit { oid } }
          }
        }
      }
    }
  }
}`

type repairPR struct {
	URL, State, HeadRefOid                             string
	IsDraft, IsInMergeQueue, Merged, IsCrossRepository *bool
	AutoMergeRequest                                   json.RawMessage
	Commits                                            gqlPRCommits
	ReviewThreads                                      struct {
		PageInfo struct{ HasNextPage *bool }
		Nodes    []repairThread
	}
}

type repairThread struct {
	ID, Path               string
	IsResolved, IsOutdated *bool
	Comments               struct{ Nodes []repairComment }
}

type repairComment struct {
	ID, Body    string
	PublishedAt time.Time
	Author      struct {
		Type  string `json:"__typename"`
		Login string
	}
	Commit, OriginalCommit struct{ OID string }
}

func (c *Client) repairSource(ctx context.Context, key watchReadKey, head string) (repairEvent, error) {
	var result struct {
		Repository struct{ PullRequest repairPR }
	}
	ref := key.ref
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "num": ref.Number}
	if err := c.doGraphQL(ctx, ref.Host, key.token, repairQuery, vars, &result); err != nil {
		return repairEvent{}, errors.New("could not verify GitHub repair source")
	}
	pr := result.Repository.PullRequest
	if !pr.matches(ref.URL, head) {
		return repairEvent{}, nil
	}
	return pr.event(), nil
}

func knownFalse(v *bool) bool { return v != nil && !*v }

func (pr *repairPR) matches(url, head string) bool {
	return strings.EqualFold(pr.URL, url) && pr.State == githubOpen && pr.HeadRefOid == head && knownFalse(pr.IsDraft) &&
		knownFalse(pr.Merged) && knownFalse(pr.IsInMergeQueue) && knownFalse(pr.IsCrossRepository) && string(pr.AutoMergeRequest) == "null"
}

func (pr *repairPR) event() repairEvent {
	if len(pr.Commits.Nodes) != 1 {
		return repairEvent{}
	}
	commit := pr.Commits.Nodes[0].Commit
	if commit.OID != pr.HeadRefOid {
		return repairEvent{}
	}
	if roll := commit.StatusCheckRollup; roll != nil && (roll.State == checkFailedState || roll.State == checkErrorState) {
		return failedCheck(roll, pr.HeadRefOid)
	}
	if !knownFalse(pr.ReviewThreads.PageInfo.HasNextPage) {
		return repairEvent{}
	}
	return latestReview(pr.ReviewThreads.Nodes, pr.HeadRefOid)
}

func failedCheck(roll *gqlCheckRollup, head string) repairEvent {
	checks, state := roll.snapshot(head)
	if state != checksFailed {
		return repairEvent{}
	}
	var selected PRCheck
	for _, c := range checks {
		if c.Status != githubCompleted || (c.Conclusion != checkFailedState && c.Conclusion != checkErrorState && c.Conclusion != "TIMED_OUT") {
			continue
		}
		if selected.ID == "" || c.ID < selected.ID {
			selected = c
		}
	}
	if selected.ID == "" {
		return repairEvent{}
	}
	return repairEvent{kind: RepairCheck, id: selected.ID, text: "Failed CI check: " + selected.Name}
}

func (thread repairThread) latestHuman(head string) (repairComment, bool) {
	if thread.ID == "" || !knownFalse(thread.IsResolved) || !knownFalse(thread.IsOutdated) || len(thread.Comments.Nodes) != 1 {
		return repairComment{}, false
	}
	c := thread.Comments.Nodes[0]
	if c.Commit.OID != head || (c.OriginalCommit.OID != "" && c.OriginalCommit.OID != head) {
		return repairComment{}, false
	}
	return c, c.valid()
}

func (c repairComment) valid() bool {
	return c.ID != "" && !c.PublishedAt.IsZero() && c.Author.Type == "User" && c.Author.Login != "" &&
		!strings.HasSuffix(strings.ToLower(c.Author.Login), "[bot]") && strings.TrimSpace(c.Body) != ""
}

func latestReview(threads []repairThread, head string) repairEvent {
	var result repairEvent
	var latest time.Time
	for _, thread := range threads {
		c, ok := thread.latestHuman(head)
		if !ok || c.PublishedAt.Before(latest) {
			continue
		}
		id := fmt.Sprintf("%q:%q:%q", thread.ID, c.ID, c.Body)
		if c.PublishedAt.Equal(latest) && id < result.id {
			continue
		}
		latest = c.PublishedAt
		result = repairEvent{kind: RepairReview, id: id, text: thread.Path + "\n" + c.Body}
	}
	return result
}
