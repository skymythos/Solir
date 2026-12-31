package clef

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	gh "github.com/SkyMythos-ai/skybot/internal/plugins/github"
)

const watchFailure = `{"data":{"repository":{"pullRequest":{
 "url":"https://github.com/org/repo/pull/1","state":"OPEN","merged":false,"isDraft":false,"isInMergeQueue":false,
 "isCrossRepository":false,"autoMergeRequest":null,"headRefOid":"HEAD","reviewDecision":"CHANGES_REQUESTED",
 "commits":{"nodes":[{"commit":{"oid":"HEAD","statusCheckRollup":{"state":"FAILURE","contexts":{
 "totalCount":1,"pageInfo":{"hasNextPage":false},"nodes":[{"__typename":"CheckRun","id":"attempt-1",
 "checkSuite":{"app":{"id":"app"}},"name":"docs-check","status":"COMPLETED","conclusion":"FAILURE","isRequired":true}]}}}}]},
 "reviewThreads":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}}`

type decisionWatchProbe struct {
	head           string
	status, checks atomic.Int32
}

func (m *decisionWatchProbe) RoundTrip(r *http.Request) (*http.Response, error) {
	defer func() { _ = r.Body.Close() }()
	var request struct{ Query string }
	if r.Method != http.MethodPost || r.URL.String() != "https://api.github.com/graphql" || json.NewDecoder(r.Body).Decode(&request) != nil || !strings.HasPrefix(request.Query, "query") {
		return nil, errors.New("unexpected GitHub operation")
	}
	if strings.HasPrefix(request.Query, "query SolirRepair") {
		m.checks.Add(1)
	} else {
		m.status.Add(1)
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(strings.ReplaceAll(watchFailure, "HEAD", m.head))), Header: http.Header{"Content-Type": {"application/json"}}}, nil
}

func TestDecisionScheduledPRRepair(t *testing.T) {
	if testing.Short() {
		t.Skip("waits for a scheduled GitHub watch interval")
	}
	f := newRepairFlow(t)
	g := f.env.gw
	f.selectPermission(t, auth.AgentAuto)
	f.policy(t, models.Active, true)
	go f.approvals.readLoop()
	index := g.bridgeIndex
	if err := index.PutPRSessionRef(bridgeindex.PRSessionRef{SessionID: f.child, PRURL: decisionTestPR, Host: "github.com", Owner: "org", Repo: "repo", Number: 1, Mode: "auto_fix"}); err != nil {
		t.Fatal(err)
	}
	transport := &decisionWatchProbe{head: f.head}
	done := make(chan error, 2)
	r := gh.NewRuntime(gh.RuntimeConfig{
		BridgeIndex: index, Client: &gh.Client{HTTPClient: &http.Client{Transport: transport}},
		OnSessionPRsChanged: g.updateSessionBoundPRs, ObserveThread: g.observeThreadPR,
		OnPRWatchEvent: g.handleGitHubPRWatchEvent, RepairEnabled: g.repairEnabled,
		OnRepairCandidate: func(ctx context.Context, c gh.RepairCandidate) error {
			err := g.handleRepairCandidate(ctx, c)
			done <- err
			return err
		},
	})
	if err := r.Start(t.Context(), map[string]string{"pr_watch_mode": "auto_fix", "poll_interval_sec": "15"}, func(string) (string, bool) { return "fixture", true }); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := r.Stop(); err != nil {
			t.Error(err)
		}
	})
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(35 * time.Second):
		t.Fatalf("missing scheduled repair, %d status requests, %d check reads, state %v", transport.status.Load(), transport.checks.Load(), requireSessionSnapshot(t, g, f.child).ThreadPullRequests)
	}
	g.asyncWG.Wait()
	f.checkFixed(t, auth.AgentAuto)
	if f.judge.calls.Load() != 0 || transport.status.Load() < 2 || transport.checks.Load() != 3 {
		t.Fatalf("expected startup observation, scheduled candidate and two freshness reads, got %d status, %d checks, %d decision calls", transport.status.Load(), transport.checks.Load(), f.judge.calls.Load())
	}
}
