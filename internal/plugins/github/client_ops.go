package github

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

const (
	issuePageLimit       = 50
	defaultIssuePageSize = 20
)

type IssueSummary struct {
	Number    int    `json:"number"`
	Title     string `json:"title"`
	State     string `json:"state"`
	Author    string `json:"author,omitempty"`
	URL       string `json:"url"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

type CreatedPR struct {
	Number int    `json:"number"`
	URL    string `json:"url"`
	Title  string `json:"title"`
}

type MergeResult struct {
	Merged  bool   `json:"merged"`
	SHA     string `json:"sha,omitempty"`
	Message string `json:"message,omitempty"`
}

func (c *Client) GetPRDetails(ctx context.Context, ref PRRef, token string) (PRDetails, error) {
	status, err := c.GetPRStatus(ctx, ref, token)
	if err != nil {
		return PRDetails{}, err
	}
	const q = `query($owner:String!,$repo:String!,$num:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$num){body comments(last:20){nodes{id body createdAt author{login}}} reviewThreads(last:30){nodes{id isResolved path line comments(last:10){nodes{id body createdAt author{login}}}}}}}}`
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "num": ref.Number}
	var res struct {
		Repository *struct {
			PullRequest *gqlPRDetailsNode `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := c.doGraphQL(ctx, ref.Host, token, q, vars, &res); err != nil || res.Repository == nil || res.Repository.PullRequest == nil {
		return c.fillPRDetailsREST(ctx, ref, status, token), nil
	}
	return res.Repository.PullRequest.toPRDetails(status), nil
}

type gqlPRDetailsNode struct {
	Body     string `json:"body"`
	Comments struct {
		Nodes []struct {
			ID        string `json:"id"`
			Body      string `json:"body"`
			CreatedAt string `json:"createdAt"`
			Author    *struct {
				Login string `json:"login"`
			} `json:"author"`
		} `json:"nodes"`
	} `json:"comments"`
	ReviewThreads struct {
		Nodes []struct {
			ID         string `json:"id"`
			IsResolved bool   `json:"isResolved"`
			Path       string `json:"path"`
			Line       int    `json:"line"`
			Comments   struct {
				Nodes []struct {
					ID        string `json:"id"`
					Body      string `json:"body"`
					CreatedAt string `json:"createdAt"`
					Author    *struct {
						Login string `json:"login"`
					} `json:"author"`
				} `json:"nodes"`
			} `json:"comments"`
		} `json:"nodes"`
	} `json:"reviewThreads"`
}

func (n *gqlPRDetailsNode) toPRDetails(status PRStatus) PRDetails {
	out := PRDetails{Status: status, Body: n.Body}
	for _, c := range n.Comments.Nodes {
		author := ""
		if c.Author != nil {
			author = c.Author.Login
		}
		out.Comments = append(out.Comments, PRComment{ID: c.ID, Author: author, Body: c.Body, CreatedAt: c.CreatedAt})
	}
	for _, th := range n.ReviewThreads.Nodes {
		mapped := PRReviewThread{ID: th.ID, Path: th.Path, Line: th.Line, IsResolved: th.IsResolved}
		for _, tc := range th.Comments.Nodes {
			author := ""
			if tc.Author != nil {
				author = tc.Author.Login
			}
			mapped.Comments = append(mapped.Comments, PRComment{ID: tc.ID, Author: author, Body: tc.Body, CreatedAt: tc.CreatedAt})
		}
		out.ReviewThreads = append(out.ReviewThreads, mapped)
	}
	return out
}

func (c *Client) fillPRDetailsREST(ctx context.Context, ref PRRef, status PRStatus, token string) PRDetails {
	out := PRDetails{Status: status}
	commentsURL := fmt.Sprintf("%s/repos/%s/%s/issues/%d/comments?per_page=20", c.restBaseURL(ref.Host), ref.Owner, ref.Repo, ref.Number)
	var comments []struct {
		ID        int64  `json:"id"`
		Body      string `json:"body"`
		CreatedAt string `json:"created_at"`
		User      struct {
			Login string `json:"login"`
		} `json:"user"`
	}
	if err := c.doREST(ctx, http.MethodGet, commentsURL, token, nil, &comments); err == nil {
		for _, item := range comments {
			out.Comments = append(out.Comments, PRComment{
				ID:        fmt.Sprintf("%d", item.ID),
				Author:    item.User.Login,
				Body:      item.Body,
				CreatedAt: item.CreatedAt,
			})
		}
	}
	return out
}

func (c *Client) ListIssues(ctx context.Context, host, owner, repo, state string, limit int, token string) ([]IssueSummary, error) {
	cleanState := strings.ToLower(strings.TrimSpace(state))
	if cleanState == "" {
		cleanState = "open"
	}
	if limit <= 0 || limit > issuePageLimit {
		limit = defaultIssuePageSize
	}
	urlStr := fmt.Sprintf(
		"%s/repos/%s/%s/issues?state=%s&per_page=%d",
		c.restBaseURL(host),
		url.PathEscape(owner),
		url.PathEscape(repo),
		url.QueryEscape(cleanState),
		limit,
	)
	var raw []struct {
		Number      int    `json:"number"`
		Title       string `json:"title"`
		State       string `json:"state"`
		HTMLURL     string `json:"html_url"`
		UpdatedAt   string `json:"updated_at"`
		PullRequest any    `json:"pull_request"`
		User        struct {
			Login string `json:"login"`
		} `json:"user"`
	}
	if err := c.doREST(ctx, http.MethodGet, urlStr, token, nil, &raw); err != nil {
		return nil, err
	}
	out := make([]IssueSummary, 0, len(raw))
	for _, item := range raw {
		if item.PullRequest != nil {
			continue
		}
		out = append(out, IssueSummary{
			Number:    item.Number,
			Title:     item.Title,
			State:     item.State,
			Author:    item.User.Login,
			URL:       item.HTMLURL,
			UpdatedAt: item.UpdatedAt,
		})
	}
	return out, nil
}

func (c *Client) CreatePR(ctx context.Context, host, owner, repo, title, body, head, base string, draft bool, token string) (CreatedPR, error) {
	urlStr := fmt.Sprintf("%s/repos/%s/%s/pulls", c.restBaseURL(host), url.PathEscape(owner), url.PathEscape(repo))
	payload := map[string]any{
		"title": title,
		"body":  body,
		"head":  head,
		"base":  base,
		"draft": draft,
	}
	var raw struct {
		Number  int    `json:"number"`
		HTMLURL string `json:"html_url"`
		Title   string `json:"title"`
	}
	if err := c.doREST(ctx, http.MethodPost, urlStr, token, payload, &raw); err != nil {
		return CreatedPR{}, err
	}
	return CreatedPR{Number: raw.Number, URL: raw.HTMLURL, Title: raw.Title}, nil
}

func (c *Client) CommentIssue(ctx context.Context, host, owner, repo string, number int, body, token string) (string, error) {
	urlStr := fmt.Sprintf("%s/repos/%s/%s/issues/%d/comments", c.restBaseURL(host), url.PathEscape(owner), url.PathEscape(repo), number)
	var raw struct {
		HTMLURL string `json:"html_url"`
	}
	if err := c.doREST(ctx, http.MethodPost, urlStr, token, map[string]string{"body": body}, &raw); err != nil {
		return "", err
	}
	return raw.HTMLURL, nil
}

func (c *Client) ReplyReviewThread(ctx context.Context, host, threadID, body, token string) (string, error) {
	const mutation = `mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id url}}}`
	var res struct {
		AddPullRequestReviewThreadReply *struct {
			Comment *struct {
				ID  string `json:"id"`
				URL string `json:"url"`
			} `json:"comment"`
		} `json:"addPullRequestReviewThreadReply"`
	}
	vars := map[string]any{"id": threadID, "body": body}
	if err := c.doGraphQL(ctx, host, token, mutation, vars, &res); err != nil {
		return "", err
	}
	if res.AddPullRequestReviewThreadReply == nil || res.AddPullRequestReviewThreadReply.Comment == nil {
		return "", errors.New("empty reply review thread response")
	}
	return fallbackString(res.AddPullRequestReviewThreadReply.Comment.URL, res.AddPullRequestReviewThreadReply.Comment.ID), nil
}

func (c *Client) ResolveReviewThread(ctx context.Context, host, threadID, token string) (bool, error) {
	const mutation = `mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}`
	var res struct {
		ResolveReviewThread *struct {
			Thread *struct {
				IsResolved bool `json:"isResolved"`
			} `json:"thread"`
		} `json:"resolveReviewThread"`
	}
	if err := c.doGraphQL(ctx, host, token, mutation, map[string]any{"id": threadID}, &res); err != nil {
		return false, err
	}
	if res.ResolveReviewThread == nil || res.ResolveReviewThread.Thread == nil {
		return false, errors.New("empty resolve review thread response")
	}
	return res.ResolveReviewThread.Thread.IsResolved, nil
}

func (c *Client) MergePR(ctx context.Context, ref PRRef, method, commitTitle, commitMessage, token string) (MergeResult, error) {
	mergeMethod := strings.ToLower(strings.TrimSpace(method))
	if mergeMethod == "" {
		mergeMethod = "squash"
	}
	urlStr := fmt.Sprintf("%s/repos/%s/%s/pulls/%d/merge", c.restBaseURL(ref.Host), url.PathEscape(ref.Owner), url.PathEscape(ref.Repo), ref.Number)
	payload := map[string]string{"merge_method": mergeMethod}
	if strings.TrimSpace(commitTitle) != "" {
		payload["commit_title"] = strings.TrimSpace(commitTitle)
	}
	if strings.TrimSpace(commitMessage) != "" {
		payload["commit_message"] = strings.TrimSpace(commitMessage)
	}
	var out MergeResult
	if err := c.doREST(ctx, http.MethodPut, urlStr, token, payload, &out); err != nil {
		return MergeResult{}, err
	}
	return out, nil
}
