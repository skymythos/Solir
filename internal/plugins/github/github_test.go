package github

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"go.uber.org/goleak"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

func TestParseAndExtractPRRefsAndSignature(t *testing.T) {
	ref, err := ParsePRRef("https://ghe.corp.local/team/app/pull/123/files", "github.com")
	if err != nil {
		t.Fatalf("ParsePRRef URL failed: %v", err)
	}
	if ref.Host != "ghe.corp.local" || ref.Owner != "team" || ref.Repo != "app" || ref.Number != 123 {
		t.Fatalf("unexpected PRRef: %+v", ref)
	}

	shortRef, err := ParsePRRef("sky/bot#7", "github.com")
	if err != nil || shortRef.URL != "https://github.com/sky/bot/pull/7" {
		t.Fatalf("ParsePRRef shorthand failed: err=%v ref=%+v", err, shortRef)
	}

	found := ExtractPRRefs("See https://github.com/a/b/pull/9 and c/d#12, also https://github.com/a/b/pull/9.", "github.com")
	if len(found) != 2 {
		t.Fatalf("expected 2 deduplicated refs, got %+v", found)
	}

	base := PRStatus{
		State:     "OPEN",
		HeadSHA:   "abc",
		Mergeable: "MERGEABLE",
		Checks:    []PRCheck{{Name: "ci", Status: "COMPLETED", Conclusion: "SUCCESS"}, {Name: "lint", Status: "IN_PROGRESS"}},
	}
	withAnotherPending := base
	withAnotherPending.Checks = []PRCheck{{Name: "ci", Status: "COMPLETED", Conclusion: "SUCCESS"}, {Name: "lint", Status: "QUEUED"}}
	if ComputePRSignature(base) != ComputePRSignature(withAnotherPending) {
		t.Fatal("expected pending/queued checks to be ignored in signature")
	}

	failed := base
	failed.Checks = []PRCheck{{Name: "ci", Status: "COMPLETED", Conclusion: "FAILURE"}}
	if ComputePRSignature(base) == ComputePRSignature(failed) {
		t.Fatal("expected failure check to change PR signature")
	}
}

func TestSameOriginRedirectGuard(t *testing.T) {
	originReq, err := http.NewRequest(http.MethodGet, "https://api.github.com/user", nil)
	if err != nil {
		t.Fatal(err)
	}
	crossHostReq, err := http.NewRequest(http.MethodGet, "https://evil.example.com/user", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := sameOriginRedirectGuard(crossHostReq, []*http.Request{originReq}); err == nil {
		t.Fatal("expected cross-host redirect to be rejected")
	}
	downgradeReq, err := http.NewRequest(http.MethodGet, "http://api.github.com/user", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := sameOriginRedirectGuard(downgradeReq, []*http.Request{originReq}); err == nil {
		t.Fatal("expected HTTPS to HTTP downgrade redirect to be rejected")
	}
}

func TestRuntimeAllToolsPollWatchAndMergedCallback(t *testing.T) {
	defer goleak.VerifyNone(t)

	var mu sync.Mutex
	failGraphQL := false
	prState := "OPEN"
	prMerged := false
	checkConclusion := "SUCCESS"
	mergedCalled := false
	watchEvents := make(chan PRWatchEvent, 4)
	sessionPRSyncs := 0

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer pat-keychain-123" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		mu.Lock()
		gqlErr := failGraphQL
		curState := prState
		curMerged := prMerged
		curCheck := checkConclusion
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/graphql":
			if gqlErr {
				http.Error(w, "rate limit", http.StatusTooManyRequests)
				return
			}
			var body struct {
				Query string `json:"query"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			switch {
			case strings.Contains(body.Query, "viewer"):
				_, _ = w.Write([]byte(`{"data":{"viewer":{"login":"octocat","name":"Octo"}}}`))
			case strings.Contains(body.Query, "reviewThreads"):
				_, _ = w.Write([]byte(`{"data":{"repository":{"pullRequest":{"body":"PR body","comments":{"nodes":[{"id":"c1","body":"hi","author":{"login":"dev"}}]},"reviewThreads":{"nodes":[{"id":"rt1","isResolved":false,"path":"a.go","line":10,"comments":{"nodes":[]}}]}}}}}`))
			case strings.Contains(body.Query, "addPullRequestReviewThreadReply"):
				_, _ = w.Write([]byte(`{"data":{"addPullRequestReviewThreadReply":{"comment":{"id":"rc1","url":"https://github.com/org/repo/pull/1#discussion_r1"}}}}`))
			case strings.Contains(body.Query, "resolveReviewThread"):
				_, _ = w.Write([]byte(`{"data":{"resolveReviewThread":{"thread":{"id":"rt1","isResolved":true}}}}`))
			default:
				_, _ = w.Write([]byte(`{"data":{"repository":{"pullRequest":{"url":"https://github.com/org/repo/pull/1","title":"Fix bug","state":"` + curState + `","merged":` + boolLiteral(curMerged) + `,"mergeable":"MERGEABLE","reviewDecision":"APPROVED","headRefName":"feat/x","baseRefName":"main","headRefOid":"sha1","commits":{"nodes":[{"commit":{"oid":"sha1","statusCheckRollup":{"state":"` + curCheck + `","contexts":{"totalCount":1,"pageInfo":{"hasNextPage":false},"nodes":[{"__typename":"CheckRun","id":"job","checkSuite":{"app":{"id":"app"}},"isRequired":true,"name":"test","status":"COMPLETED","conclusion":"` + curCheck + `"}]}}}}]}}}}}`))
			}
		case "/repos/org/repo/pulls/1":
			_, _ = w.Write([]byte(`{"html_url":"https://github.com/org/repo/pull/1","title":"Fix bug","state":"open","merged":false,"mergeable_state":"clean","head":{"ref":"feat/x","sha":"sha1"},"base":{"ref":"main"}}`))
		case "/repos/org/repo/commits/sha1/check-runs":
			_, _ = w.Write([]byte(`{"check_runs":[{"id":2,"head_sha":"sha1","name":"test","status":"completed","conclusion":"success"}]}`))
		case "/repos/org/repo/issues":
			_, _ = w.Write([]byte(`[{"number":5,"title":"Bug","state":"open","html_url":"https://github.com/org/repo/issues/5","user":{"login":"alice"}}]`))
		case "/repos/org/repo/pulls":
			_, _ = w.Write([]byte(`{"number":9,"html_url":"https://github.com/org/repo/pull/9","title":"New PR"}`))
		case "/repos/org/repo/issues/5/comments":
			_, _ = w.Write([]byte(`{"html_url":"https://github.com/org/repo/issues/5#issuecomment-1"}`))
		case "/repos/org/repo/pulls/1/merge":
			_, _ = w.Write([]byte(`{"merged":true,"sha":"merge-sha","message":"Pull Request successfully merged"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	idx, err := bridgeindex.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = idx.Close() }()

	client := NewClient()
	client.BaseURLOverride = srv.URL
	var lastSyncedPRs []string

	rt := NewRuntime(RuntimeConfig{
		BridgeIndex: idx,
		Client:      client,
		ResolveCLIToken: func(context.Context, string) (string, bool) {
			return "gh-cli-fallback", true
		},
		OnSessionPRsChanged: func(_ string, urls []string) {
			sessionPRSyncs++
			lastSyncedPRs = urls
		},
		OnPRWatchEvent: func(event PRWatchEvent) error {
			watchEvents <- event
			return nil
		},
		OnPRMerged: func(_ string, _ PRRef, base string) {
			if base == "main" {
				mergedCalled = true
			}
		},
	})

	secrets := map[string]string{KeychainRefPAT: "pat-keychain-123"}
	getSecret := func(k string) (string, bool) {
		v, ok := secrets[k]
		return v, ok
	}
	cfg := map[string]string{"default_host": "github.com", "pr_watch_mode": "notify_and_draft", "auto_sync_merged": "true"}

	if err := rt.Start(context.Background(), cfg, getSecret); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rt.Stop() }()

	testResp, err := rt.TestConnection(context.Background(), cfg, getSecret)
	if err != nil || !testResp.GetOk() || testResp.GetAccountLabel() != "octocat" {
		t.Fatalf("TestConnection failed: %+v err=%v", testResp, err)
	}

	if len(rt.Tools()) != 10 {
		t.Fatalf("expected 10 GitHub tools, got %d", len(rt.Tools()))
	}

	if _, err := rt.InvokeTool(context.Background(), plugins.PluginToolCall{
		SessionID: "sess-1",
		ToolName:  "github_manage_session_prs",
		Input:     json.RawMessage(`{"action":"attach","pr":"org/repo#1"}`),
	}); err != nil {
		t.Fatalf("attach PR failed: %v", err)
	}
	if sessionPRSyncs != 1 || len(lastSyncedPRs) != 1 || lastSyncedPRs[0] != "https://github.com/org/repo/pull/1" {
		t.Fatalf("unexpected session PR sync: count=%d urls=%v", sessionPRSyncs, lastSyncedPRs)
	}

	select {
	case first := <-watchEvents:
		if first.CurrentStatus.State != "OPEN" || first.CurrentStatus.ChecksState != checksSuccessful {
			t.Fatalf("unexpected first observation %+v", first)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("expected notification on attach")
	}
	rt.stopWatchLoop()
	for _, call := range []plugins.PluginToolCall{
		{SessionID: "sess-1", ToolName: "github_get_pr_status", Input: json.RawMessage(`{"pr":"org/repo#1"}`)},
		{SessionID: "sess-1", ToolName: "github_get_pr_details", Input: json.RawMessage(`{"pr":"org/repo#1"}`)},
		{SessionID: "sess-1", ToolName: "github_get_pr_changes", Input: json.RawMessage(`{"pr":"org/repo#1"}`)},
		{SessionID: "sess-1", ToolName: "github_list_issues", Input: json.RawMessage(`{"owner":"org","repo":"repo"}`)},
		{SessionID: "sess-1", ToolName: "github_create_pr", Input: json.RawMessage(`{"owner":"org","repo":"repo","title":"New PR","head":"feat","base":"main"}`)},
		{SessionID: "sess-1", ToolName: "github_reply_review_thread", Input: json.RawMessage(`{"thread_id":"rt1","body":"done"}`)},
		{SessionID: "sess-1", ToolName: "github_resolve_review_thread", Input: json.RawMessage(`{"thread_id":"rt1"}`)},
		{SessionID: "sess-1", ToolName: "github_comment_issue", Input: json.RawMessage(`{"owner":"org","repo":"repo","number":5,"body":"ack"}`)},
		{SessionID: "sess-1", ToolName: "github_merge_pr", Input: json.RawMessage(`{"pr":"org/repo#1","method":"squash"}`)},
	} {
		if _, err := rt.InvokeTool(context.Background(), call); err != nil {
			t.Fatalf("InvokeTool(%s) failed: %v", call.ToolName, err)
		}
	}

	mu.Lock()
	failGraphQL = true
	mu.Unlock()
	if _, err := rt.InvokeTool(context.Background(), plugins.PluginToolCall{
		SessionID: "sess-1",
		ToolName:  "github_get_pr_status",
		Input:     json.RawMessage(`{"pr":"org/repo#1"}`),
	}); err != nil {
		t.Fatalf("expected REST fallback on GraphQL error, got %v", err)
	}

	mu.Lock()
	failGraphQL = false
	checkConclusion = "FAILURE"
	prState = "MERGED"
	prMerged = true
	mu.Unlock()

	changed, err := rt.PollOnce(context.Background())
	if err != nil || changed != 1 || len(watchEvents) != 1 || mergedCalled {
		t.Fatalf("expected one read-only watch event, changed=%d watch=%d merged=%v err=%v", changed, len(watchEvents), mergedCalled, err)
	}

	if event := <-watchEvents; event.CurrentStatus.ChecksState != checksFailed || event.PreviousSignature == "" {
		t.Fatalf("missing failed rerun, got %+v", event)
	}
	actResp, err := rt.HandleAction(context.Background(), "github-pr-watch", "poll_now", "")
	if err != nil || !actResp.GetOk() || mergedCalled {
		t.Fatalf("poll_now changed a checkout: %+v err=%v", actResp, err)
	}
	actResp, err = rt.HandleAction(t.Context(), "github-pr-watch", SyncMerged, "")
	if err != nil || !actResp.GetOk() || !mergedCalled {
		t.Fatalf("explicit sync did not reach the merge handler: %+v err=%v", actResp, err)
	}
}

func boolLiteral(v bool) string {
	if v {
		return "true"
	}
	return "false"
}

func TestGitHubTokenBoundToConfiguredHost(t *testing.T) {
	r := NewRuntime(RuntimeConfig{})
	r.getSecret = func(string) (string, bool) { return "fixture", true }
	if _, err := r.requireToken(t.Context(), "github.com"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.requireToken(t.Context(), "unconfigured.example.com"); err == nil {
		t.Fatal("unconfigured host accepted credentials")
	}
}
