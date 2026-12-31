package github

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/httpbody"
)

const maxRedirects = 5

const (
	githubCompleted = "COMPLETED"
	githubMerged    = "MERGED"
)

const apiRequestLimit = 20 * time.Second

const maxResponseBytes = 4 << 20

type ViewerInfo struct {
	Login string `json:"login"`
	Name  string `json:"name,omitempty"`
}

type PRCheck struct {
	ID         string `json:"id,omitempty"`
	AppID      string `json:"appId,omitempty"`
	Kind       string `json:"kind,omitempty"`
	Required   bool   `json:"required"`
	HeadSHA    string `json:"headSha,omitempty"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion,omitempty"`
	DetailsURL string `json:"detailsUrl,omitempty"`
}

type PRReviewThread struct {
	ID         string      `json:"id"`
	Path       string      `json:"path"`
	Line       int         `json:"line,omitempty"`
	IsResolved bool        `json:"isResolved"`
	Comments   []PRComment `json:"comments,omitempty"`
}

type PRComment struct {
	ID        string `json:"id"`
	Author    string `json:"author"`
	Body      string `json:"body"`
	CreatedAt string `json:"createdAt,omitempty"`
}

type PRStatus struct {
	draft           *bool
	crossRepository *bool
	inMergeQueue    bool
	autoMerge       bool
	URL             string    `json:"url"`
	Title           string    `json:"title"`
	State           string    `json:"state"`
	Merged          bool      `json:"merged"`
	Mergeable       string    `json:"mergeable"`
	ReviewDecision  string    `json:"reviewDecision,omitempty"`
	HeadRef         string    `json:"headRef"`
	BaseRef         string    `json:"baseRef"`
	HeadSHA         string    `json:"headSha"`
	Checks          []PRCheck `json:"checks,omitempty"`
	ChecksState     string    `json:"checksState"`
	Signature       string    `json:"signature"`
}

type PRDetails struct {
	Status        PRStatus         `json:"status"`
	Body          string           `json:"body,omitempty"`
	ReviewThreads []PRReviewThread `json:"reviewThreads,omitempty"`
	Comments      []PRComment      `json:"comments,omitempty"`
}

type Client struct {
	HTTPClient      *http.Client
	BaseURLOverride string
}

func NewClient() *Client {
	return &Client{
		HTTPClient: &http.Client{
			Timeout:       apiRequestLimit,
			Transport:     &http.Transport{Proxy: http.ProxyFromEnvironment},
			CheckRedirect: sameOriginRedirectGuard,
		},
	}
}

func sameOriginRedirectGuard(req *http.Request, via []*http.Request) error {
	if len(via) >= maxRedirects {
		return errors.New("stopped after 5 redirects")
	}
	if len(via) == 0 || via[0].URL == nil || req.URL == nil {
		return nil
	}
	origin := via[0].URL
	if origin.Scheme == "https" && req.URL.Scheme != "https" {
		return errors.New("refused HTTPS to HTTP redirect downgrade")
	}
	if !strings.EqualFold(origin.Host, req.URL.Host) {
		return fmt.Errorf("refused cross-host redirect from %s to %s", origin.Host, req.URL.Host)
	}
	return nil
}

func (c *Client) httpClient() *http.Client {
	if c != nil && c.HTTPClient != nil {
		return c.HTTPClient
	}
	return NewClient().HTTPClient
}

func (c *Client) graphqlURL(host string) string {
	if c != nil && strings.TrimSpace(c.BaseURLOverride) != "" {
		return strings.TrimRight(c.BaseURLOverride, "/") + "/graphql"
	}
	clean := NormalizeHost(host)
	if clean == "github.com" {
		return "https://api.github.com/graphql"
	}
	return "https://" + clean + "/api/graphql"
}

func (c *Client) restBaseURL(host string) string {
	if c != nil && strings.TrimSpace(c.BaseURLOverride) != "" {
		return strings.TrimRight(c.BaseURLOverride, "/")
	}
	clean := NormalizeHost(host)
	if clean == "github.com" {
		return "https://api.github.com"
	}
	return "https://" + clean + "/api/v3"
}

func (c *Client) doREST(ctx context.Context, method, fullURL, token string, reqBody any, out any) error {
	var reader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, fullURL, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Solir-GitHub-Plugin/1.0")
	if strings.TrimSpace(token) != "" {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(token))
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	status, body, err := httpbody.Do(c.httpClient(), req, maxResponseBytes)
	if err != nil {
		return err
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		return fmt.Errorf("github HTTP %d: %s", status, strings.TrimSpace(string(body)))
	}
	if out == nil || len(bytes.TrimSpace(body)) == 0 {
		return nil
	}
	return json.Unmarshal(body, out)
}

func (c *Client) doGraphQL(ctx context.Context, host, token, query string, vars map[string]any, dataOut any) error {
	payload := map[string]any{"query": query, "variables": vars}
	var env struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := c.doREST(ctx, http.MethodPost, c.graphqlURL(host), token, payload, &env); err != nil {
		return err
	}
	if len(env.Errors) > 0 {
		return fmt.Errorf("github graphql error: %s", env.Errors[0].Message)
	}
	if dataOut == nil || len(env.Data) == 0 {
		return nil
	}
	return json.Unmarshal(env.Data, dataOut)
}

func (c *Client) Viewer(ctx context.Context, host, token string) (ViewerInfo, error) {
	var gqlData struct {
		Viewer ViewerInfo `json:"viewer"`
	}
	if err := c.doGraphQL(ctx, host, token, `query{viewer{login name}}`, nil, &gqlData); err == nil && gqlData.Viewer.Login != "" {
		return gqlData.Viewer, nil
	}
	var restViewer ViewerInfo
	if err := c.doREST(ctx, http.MethodGet, c.restBaseURL(host)+"/user", token, nil, &restViewer); err != nil {
		return ViewerInfo{}, err
	}
	if strings.TrimSpace(restViewer.Login) == "" {
		return ViewerInfo{}, errors.New("github viewer response missing login")
	}
	return restViewer, nil
}

func (c *Client) GetPRStatus(ctx context.Context, ref PRRef, token string) (PRStatus, error) {
	if st, err := c.getPRStatusGraphQL(ctx, ref, token); err == nil {
		return st, nil
	}
	return c.getPRStatusREST(ctx, ref, token)
}

const prCommitChecks = `      commits(last:1) {
        nodes { commit {
          oid statusCheckRollup {
            state
            contexts(first:50) {
              totalCount pageInfo { hasNextPage }
              nodes {
                __typename
                ... on CheckRun {
                  id name status conclusion detailsUrl isRequired(pullRequestNumber:$num)
                  checkSuite { app { id } }
                }
                ... on StatusContext { id context state targetUrl isRequired(pullRequestNumber:$num) }
              }
            }
          }
        } }
      }`

func (c *Client) getPRStatusGraphQL(ctx context.Context, ref PRRef, token string) (PRStatus, error) {
	const q = `query($owner:String!, $repo:String!, $num:Int!) {
  repository(owner:$owner, name:$repo) {
    pullRequest(number:$num) {
      url title state merged mergeable reviewDecision headRefName baseRefName headRefOid
      isDraft isInMergeQueue isCrossRepository autoMergeRequest { enabledAt }
` + prCommitChecks + `
    }
  }
}`
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "num": ref.Number}
	var res struct {
		Repository *gqlPRStatusRepo `json:"repository"`
	}
	if err := c.doGraphQL(ctx, ref.Host, token, q, vars, &res); err != nil {
		return PRStatus{}, err
	}
	if res.Repository == nil || res.Repository.PullRequest == nil {
		return PRStatus{}, errors.New("pull request not found")
	}
	node := res.Repository.PullRequest
	if node.HeadRefOid == "" || node.State == "" || node.URL != "" && !strings.EqualFold(node.URL, ref.URL) {
		return PRStatus{}, errors.New("invalid GitHub pull request identity or state")
	}
	return node.toPRStatus(ref), nil
}

type gqlPRStatusRepo struct {
	PullRequest *gqlPRStatusNode `json:"pullRequest"`
}

type gqlPRCommits struct {
	Nodes []struct {
		Commit struct {
			OID               string          `json:"oid"`
			StatusCheckRollup *gqlCheckRollup `json:"statusCheckRollup"`
		} `json:"commit"`
	} `json:"nodes"`
}

type gqlPRStatusNode struct {
	IsCrossRepository *bool
	IsDraft           *bool        `json:"isDraft"`
	IsInMergeQueue    bool         `json:"isInMergeQueue"`
	AutoMergeRequest  *struct{}    `json:"autoMergeRequest"`
	URL               string       `json:"url"`
	Title             string       `json:"title"`
	State             string       `json:"state"`
	Merged            bool         `json:"merged"`
	Mergeable         string       `json:"mergeable"`
	ReviewDecision    string       `json:"reviewDecision"`
	HeadRefName       string       `json:"headRefName"`
	BaseRefName       string       `json:"baseRefName"`
	HeadRefOid        string       `json:"headRefOid"`
	Commits           gqlPRCommits `json:"commits"`
}

func (n *gqlPRStatusNode) toPRStatus(ref PRRef) PRStatus {
	st := PRStatus{
		draft:           n.IsDraft,
		crossRepository: n.IsCrossRepository,
		inMergeQueue:    n.IsInMergeQueue,
		autoMerge:       n.AutoMergeRequest != nil,
		URL:             fallbackString(n.URL, ref.URL),
		Title:           n.Title,
		State:           n.State,
		Merged:          n.Merged,
		Mergeable:       n.Mergeable,
		ReviewDecision:  n.ReviewDecision,
		HeadRef:         n.HeadRefName,
		BaseRef:         n.BaseRefName,
		HeadSHA:         n.HeadRefOid,
	}
	st.ChecksState = checksUnknown
	if len(n.Commits.Nodes) == 1 {
		commit := n.Commits.Nodes[0].Commit
		if commit.OID == st.HeadSHA && st.HeadSHA != "" && commit.StatusCheckRollup != nil {
			st.Checks, st.ChecksState = commit.StatusCheckRollup.snapshot(st.HeadSHA)
		}
	}
	st.Signature = ComputePRSignature(st)
	return st
}

func (c *Client) getPRStatusREST(ctx context.Context, ref PRRef, token string) (PRStatus, error) {
	urlStr := fmt.Sprintf("%s/repos/%s/%s/pulls/%d", c.restBaseURL(ref.Host), ref.Owner, ref.Repo, ref.Number)
	var raw struct {
		HTMLURL        string `json:"html_url"`
		Title          string `json:"title"`
		State          string `json:"state"`
		Merged         bool   `json:"merged"`
		MergeableState string `json:"mergeable_state"`
		Head           struct {
			Ref string `json:"ref"`
			SHA string `json:"sha"`
		} `json:"head"`
		Base struct {
			Ref string `json:"ref"`
		} `json:"base"`
	}
	if err := c.doREST(ctx, http.MethodGet, urlStr, token, nil, &raw); err != nil {
		return PRStatus{}, err
	}
	if raw.Head.SHA == "" || raw.State == "" || raw.HTMLURL != "" && !strings.EqualFold(raw.HTMLURL, ref.URL) {
		return PRStatus{}, errors.New("invalid GitHub pull request identity or state")
	}
	state := strings.ToUpper(raw.State)
	if raw.Merged {
		state = githubMerged
	}
	st := PRStatus{
		URL:       fallbackString(raw.HTMLURL, ref.URL),
		Title:     raw.Title,
		State:     state,
		Merged:    raw.Merged,
		Mergeable: strings.ToUpper(fallbackString(raw.MergeableState, "UNKNOWN")),
		HeadRef:   raw.Head.Ref,
		BaseRef:   raw.Base.Ref,
		HeadSHA:   raw.Head.SHA,
	}
	st.ChecksState = checksUnknown
	checks, err := c.fetchRESTCheckRuns(ctx, ref, raw.Head.SHA, token)
	if err != nil {
		return PRStatus{}, err
	}
	st.Checks = checks
	st.Signature = ComputePRSignature(st)
	return st, nil
}

func (c *Client) fetchRESTCheckRuns(ctx context.Context, ref PRRef, sha, token string) ([]PRCheck, error) {
	urlStr := fmt.Sprintf("%s/repos/%s/%s/commits/%s/check-runs?filter=latest", c.restBaseURL(ref.Host), ref.Owner, ref.Repo, sha)
	var res struct {
		CheckRuns []struct {
			ID      json.Number `json:"id"`
			HeadSHA string      `json:"head_sha"`
			App     struct {
				ID json.Number `json:"id"`
			} `json:"app"`
			Name       string `json:"name"`
			Status     string `json:"status"`
			Conclusion string `json:"conclusion"`
			HTMLURL    string `json:"html_url"`
		} `json:"check_runs"`
	}
	if err := c.doREST(ctx, http.MethodGet, urlStr, token, nil, &res); err != nil {
		return nil, err
	}
	out := make([]PRCheck, 0, len(res.CheckRuns))
	for _, r := range res.CheckRuns {
		if r.HeadSHA != sha {
			continue
		}
		out = append(out, PRCheck{
			Kind: checkRun, ID: r.ID.String(), AppID: r.App.ID.String(), HeadSHA: r.HeadSHA,
			Name:       r.Name,
			Status:     strings.ToUpper(r.Status),
			Conclusion: strings.ToUpper(r.Conclusion),
			DetailsURL: r.HTMLURL,
		})
	}
	return out, nil
}

func fallbackString(val, def string) string {
	if trimmed := strings.TrimSpace(val); trimmed != "" {
		return trimmed
	}
	return def
}
