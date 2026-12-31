package github

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
)

const (
	repairURL    = "https://github.com/org/repo/pull/1"
	repairHead   = "0123456789abcdef0123456789abcdef01234567"
	repairStatus = `{"data":{"repository":{"pullRequest":{"url":"` + repairURL + `","state":"OPEN","merged":false,"isDraft":false,"isInMergeQueue":false,"isCrossRepository":false,"autoMergeRequest":null,"headRefOid":"` + repairHead + `","commits":{"nodes":[{"commit":{"oid":"` + repairHead + `","statusCheckRollup":{"state":"FAILURE","contexts":{"totalCount":1,"pageInfo":{"hasNextPage":false},"nodes":[{"__typename":"CheckRun","id":"attempt-1","checkSuite":{"app":{"id":"app"}},"name":"unit","status":"COMPLETED","conclusion":"FAILURE","isRequired":true}]}}}}]},"reviewThreads":{"pageInfo":{"hasNextPage":false},"nodes":[{"id":"thread","isResolved":false,"isOutdated":false,"path":"file.go","comments":{"nodes":[{"id":"comment","body":"Check the input","publishedAt":"2026-01-01T12:00:00Z","author":{"__typename":"User","login":"reviewer"},"commit":{"oid":"` + repairHead + `"}}]}}]}}}}}`
)

type repairFixture struct {
	r              *Runtime
	idx            *bridgeindex.Store
	token, payload string
	enabled        bool
	reads, notices int
	candidates     []RepairCandidate
	duringRead     func()
}

func (f *repairFixture) setWatch(t *testing.T, session, mode string) {
	t.Helper()
	if err := f.idx.PutPRSessionRef(bridgeindex.PRSessionRef{SessionID: session, PRURL: repairURL, Host: "github.com", Owner: "org", Repo: "repo", Number: 1, Mode: mode}); err != nil {
		t.Fatal(err)
	}
}

func (f *repairFixture) read(req *http.Request) (*http.Response, error) {
	var payload struct{ Query string }
	if err := json.NewDecoder(req.Body).Decode(&payload); err != nil {
		return nil, err
	}
	if req.Method != http.MethodPost || req.URL.Path != "/graphql" || !strings.HasPrefix(payload.Query, "query") {
		return nil, errors.New("expected GraphQL read")
	}
	if strings.Contains(payload.Query, "SolirRepair") {
		f.reads++
		if f.duringRead != nil {
			f.duringRead()
		}
	}
	return pollResponse(f.payload), nil
}

func newRepairFixture(t *testing.T) *repairFixture {
	t.Helper()
	f := &repairFixture{idx: watchIndex(t), payload: repairStatus, token: "fixture", enabled: true}
	f.setWatch(t, "child", activeWatch)
	cfg := watchRuntimeConfig(f.idx, f.read, func(PRWatchEvent) error { f.notices++; return nil })
	cfg.ResolveCLIToken = func(context.Context, string) (string, bool) { return f.token, f.token != "" }
	cfg.RepairEnabled = func(session, url, head string) bool {
		return f.enabled && session != "" && url == repairURL && head == repairHead
	}
	cfg.OnRepairCandidate = func(_ context.Context, c RepairCandidate) error { f.candidates = append(f.candidates, c); return nil }
	f.r = NewRuntime(cfg)
	f.r.applyConfig(map[string]string{"pr_watch_mode": activeWatch}, nil)
	return f
}

func (f *repairFixture) poll(t *testing.T, purpose refreshPurpose) {
	t.Helper()
	if _, err := f.r.pollWatches(t.Context(), purpose); err != nil {
		t.Fatal(err)
	}
}

func TestRepairOnlyScheduledExplicitWatches(t *testing.T) {
	f := newRepairFixture(t)
	f.poll(t, observeOnly)
	f.poll(t, explicitSync)
	f.enabled = false
	f.poll(t, scheduledRefresh)
	f.enabled = true
	f.r.applyConfig(map[string]string{"pr_watch_mode": passiveWatch}, nil)
	f.poll(t, scheduledRefresh)
	f.r.applyConfig(map[string]string{"pr_watch_mode": activeWatch}, nil)
	f.setWatch(t, "child", passiveWatch)
	f.poll(t, scheduledRefresh)
	if f.reads != 0 || len(f.candidates) != 0 || f.notices != 1 {
		t.Fatal("observations or disabled settings started repair")
	}
	f.setWatch(t, "child", activeWatch)
	f.setWatch(t, "sibling", activeWatch)
	f.poll(t, scheduledRefresh)
	if f.reads != 1 || len(f.candidates) != 2 || f.notices != 2 {
		t.Fatal("repair evidence was not shared, or notices were replayed")
	}
	c := f.candidates[0]
	if c.SessionID != "child" || c.Kind != "check" || c.Text != "Failed CI check: unit" || c.HeadSHA != repairHead || c.Ref.URL != repairURL || c.EventID == "" {
		t.Fatal("wrong candidate")
	}
	if err := c.Recheck(t.Context()); err != nil {
		t.Fatal(err)
	}
	f.poll(t, scheduledRefresh)
	if f.candidates[2].EventID != c.EventID {
		t.Fatal("unstable attempt identity")
	}
	f.payload = strings.Replace(repairStatus, "attempt-1", "attempt-2", 1)
	if c.Recheck(t.Context()) == nil {
		t.Fatal("accepted superseded attempt")
	}
	f.poll(t, scheduledRefresh)
	if f.candidates[4].EventID == c.EventID {
		t.Fatal("new attempt reused earlier event")
	}
}

func TestRepairReviewRequiresCurrentUnresolvedHumanComment(t *testing.T) {
	f := newRepairFixture(t)
	review := strings.ReplaceAll(repairStatus, "FAILURE", "SUCCESS")
	f.payload = review
	f.poll(t, scheduledRefresh)
	if len(f.candidates) != 1 || f.candidates[0].Kind != "review" || f.candidates[0].Text != "file.go\nCheck the input" {
		t.Fatal("missing review")
	}
	c := f.candidates[0]
	for _, change := range [][2]string{
		{`"isResolved":false`, `"isResolved":true`},
		{`"isOutdated":false`, `"isOutdated":true`},
		{`"User"`, `"Bot"`},
		{`"commit":{"oid":"` + repairHead + `"}}]`, `"commit":{"oid":"old"}}]`},
		{`"pageInfo":{"hasNextPage":false},"nodes":[{"id":"thread"`, `"pageInfo":{"hasNextPage":true},"nodes":[{"id":"thread"`},
	} {
		f.payload = strings.Replace(review, change[0], change[1], 1)
		f.poll(t, scheduledRefresh)
		if c.Recheck(t.Context()) == nil || len(f.candidates) != 1 {
			t.Fatalf("ineligible review: %s", change[0])
		}
	}
	f.payload = strings.Replace(review, "Check the input", "Check the output", 1)
	if c.Recheck(t.Context()) == nil {
		t.Fatal("comment was edited")
	}
	f.poll(t, scheduledRefresh)
	if len(f.candidates) != 2 || f.candidates[1].EventID == c.EventID {
		t.Fatal("edited review reused event")
	}
}

func TestRepairRecheckRejectsRevocation(t *testing.T) {
	f := newRepairFixture(t)
	f.poll(t, scheduledRefresh)
	c := f.candidates[0]
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	if !errors.Is(c.Recheck(canceled), context.Canceled) {
		t.Fatal("missing cancellation")
	}
	f.token = "rotated"
	if c.Recheck(t.Context()) == nil || f.reads != 1 {
		t.Fatal("token changed")
	}
	f.token = "fixture"
	f.duringRead = func() {
		if err := f.idx.DeletePRSessionRef("child", repairURL); err != nil {
			t.Fatal(err)
		}
		f.setWatch(t, "child", activeWatch)
	}
	if c.Recheck(t.Context()) == nil {
		t.Fatal("watch was replaced during read")
	}
	f.duringRead = nil
	f.poll(t, scheduledRefresh)
	if err := f.r.Stop(); err != nil {
		t.Fatal(err)
	}
	if f.candidates[1].Recheck(t.Context()) == nil {
		t.Fatal("runtime stopped")
	}
}

func TestRepairSkipClosedDraftForkAndStaleChecks(t *testing.T) {
	f := newRepairFixture(t)
	f.poll(t, scheduledRefresh)
	c := f.candidates[0]
	for _, change := range [][2]string{
		{"OPEN", "CLOSED"},
		{`"merged":false`, `"merged":true`},
		{`"isDraft":false`, `"isDraft":null`},
		{`"isDraft":false`, `"isDraft":true`},
		{`"isInMergeQueue":false`, `"isInMergeQueue":true`},
		{`"autoMergeRequest":null`, `"autoMergeRequest":{}`},
		{`"isCrossRepository":false`, `"isCrossRepository":true`},
		{`"isCrossRepository":false`, `"isCrossRepository":null`},
		{"COMPLETED", "IN_PROGRESS"},
		{`"totalCount":1`, `"totalCount":2`},
		{repairHead, "stale"},
		{`"oid":"` + repairHead + `"`, `"oid":"previous"`},
	} {
		f.payload = strings.Replace(repairStatus, change[0], change[1], 1)
		if c.Recheck(t.Context()) == nil {
			t.Fatalf("rechecked invalid state %s", change[0])
		}
		f.poll(t, scheduledRefresh)
		if len(f.candidates) != 1 {
			t.Fatalf("emitted invalid state %s", change[0])
		}
	}
}

func TestRepairRejectsReviewDecisionWithoutPublishedComment(t *testing.T) {
	f := newRepairFixture(t)
	review := strings.ReplaceAll(repairStatus, "FAILURE", "SUCCESS")
	review = strings.Replace(review, `"state":"OPEN"`, `"state":"OPEN","reviewDecision":"CHANGES_REQUESTED"`, 1)
	f.payload = strings.Replace(review, `"publishedAt":"2026-01-01T12:00:00Z"`, `"publishedAt":null`, 1)
	f.poll(t, scheduledRefresh)
	if len(f.candidates) != 0 {
		t.Fatal("review decision alone must not start a repair")
	}
	f.payload = review
	f.poll(t, scheduledRefresh)
	if len(f.candidates) != 1 || f.notices != 1 {
		t.Fatal("published review should be visible even with unchanged PR status")
	}
	old := f.candidates[0]
	f.payload = repairStatus
	if old.Recheck(t.Context()) == nil {
		t.Fatal("CI failure takes precedence over pending review")
	}
}

func TestRepairAdmissionFailureDoesNotReplayNotices(t *testing.T) {
	f := newRepairFixture(t)
	rejected := errors.New("candidate rejected")
	callback := f.r.cfg.OnRepairCandidate
	f.r.cfg.OnRepairCandidate = func(ctx context.Context, c RepairCandidate) error {
		if err := callback(ctx, c); err != nil {
			return err
		}
		return rejected
	}
	if n, err := f.r.pollWatches(t.Context(), scheduledRefresh); n != 1 || !errors.Is(err, rejected) {
		t.Fatalf("notice receipt lost after rejection: %d %v", n, err)
	}
	f.r.cfg.OnRepairCandidate = callback
	f.poll(t, observeOnly)
	if len(f.candidates) != 1 {
		t.Fatal("manual poll resubmitted repair")
	}
	f.poll(t, scheduledRefresh)
	if f.notices != 1 || len(f.candidates) != 2 || f.candidates[0].EventID != f.candidates[1].EventID {
		t.Fatal("retry did not preserve candidate identity")
	}
}

func TestRepairDetachDuringSupplementalQuery(t *testing.T) {
	f := newRepairFixture(t)
	f.duringRead = func() {
		if err := f.idx.DeletePRSessionRef("child", repairURL); err != nil {
			t.Fatal(err)
		}
	}
	_, err := f.r.pollWatches(t.Context(), scheduledRefresh)
	if !errors.Is(err, errStaleRepair) || len(f.candidates) != 0 {
		t.Fatal("candidate offered after watch removed")
	}
}

func TestRepairDeterministicFailuresAndLatestReview(t *testing.T) {
	var response struct {
		Data struct {
			Repository struct{ PullRequest repairPR }
		}
	}
	if err := json.Unmarshal([]byte(repairStatus), &response); err != nil {
		t.Fatal(err)
	}
	pr := response.Data.Repository.PullRequest
	roll := pr.Commits.Nodes[0].Commit.StatusCheckRollup
	original := roll.Contexts.Nodes[0]
	other := original
	other.ID, other.Name = "attempt-0", "lint"
	roll.Contexts.Nodes = []gqlCheck{original, other}
	roll.Contexts.TotalCount = 2
	first := pr.event()
	roll.Contexts.Nodes = []gqlCheck{other, original}
	if first.id != "attempt-0" || first != pr.event() {
		t.Fatal("check order changed candidate")
	}
	roll.Contexts.Nodes = []gqlCheck{original, original}
	if pr.event().id != "" {
		t.Fatal("ambiguous check attempts must not start repair")
	}
	pr.Commits.Nodes[0].Commit.StatusCheckRollup = nil
	thread := pr.ReviewThreads.Nodes[0]
	comment := thread.Comments.Nodes[0]
	comment.Body = "Newest"
	comment.ID = "next"
	comment.PublishedAt = comment.PublishedAt.Add(time.Minute)
	thread.ID = "new-thread"
	thread.Comments.Nodes = []repairComment{comment}
	pr.ReviewThreads.Nodes = append([]repairThread{thread}, pr.ReviewThreads.Nodes...)
	if pr.event().text != "file.go\nNewest" {
		t.Fatal("review selection depended on thread order")
	}
}
