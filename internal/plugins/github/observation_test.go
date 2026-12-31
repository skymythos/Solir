package github

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
)

type pollTransport func(*http.Request) (*http.Response, error)

func (f pollTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func pollResponse(body string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

func rollupResponse(sha string) string {
	return `{"data":{"repository":{"pullRequest":{"state":"OPEN","headRefOid":"` + sha + `","commits":{"nodes":[{"commit":{"oid":"` + sha + `"}}]}}}}}`
}

func watchIndex(t *testing.T) *bridgeindex.Store {
	t.Helper()
	idx, err := bridgeindex.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := idx.Close(); err != nil {
			t.Error(err)
		}
	})
	return idx
}

func attachWatch(t *testing.T, idx *bridgeindex.Store, sessions ...string) {
	t.Helper()
	for _, sid := range sessions {
		err := idx.PutPRSessionRef(bridgeindex.PRSessionRef{
			SessionID: sid, PRURL: "https://github.com/org/repo/pull/1",
			Host: "github.com", Owner: "org", Repo: "repo", Number: 1,
			Pinned: true, Mode: "notify_and_draft",
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestWatchSubscribersAdvanceIndependently(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one", "two")
	var events []string
	sha := "A"
	reads := 0
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		reads++
		return pollResponse(rollupResponse(sha)), nil
	}, func(ev PRWatchEvent) error {
		events = append(events, ev.SessionID+ev.CurrentStatus.HeadSHA)
		return nil
	})
	rt := NewRuntime(cfg)
	if n, err := rt.PollOnce(t.Context()); err != nil || n != 2 || reads != 1 || !slices.Equal(events, []string{"oneA", "twoA"}) {
		t.Fatalf("first poll got %d updates, %d reads and %v, error %v", n, reads, events, err)
	}
	rt = NewRuntime(cfg)
	if n, err := rt.PollOnce(t.Context()); err != nil || n != 0 || reads != 2 || len(events) != 2 {
		t.Fatalf("restart got %d updates, %d reads and %v, error %v", n, reads, events, err)
	}
	sha = "B"
	if n, err := rt.PollOnce(t.Context()); err != nil || n != 2 || reads != 3 || !slices.Equal(events, []string{"oneA", "twoA", "oneB", "twoB"}) {
		t.Fatalf("update got %d updates, %d reads and %v, error %v", n, reads, events, err)
	}
}

func watchRuntimeConfig(idx *bridgeindex.Store, read pollTransport, deliver func(PRWatchEvent) error) RuntimeConfig {
	return RuntimeConfig{
		BridgeIndex:     idx,
		Client:          &Client{HTTPClient: &http.Client{Transport: read}},
		ResolveCLIToken: func(context.Context, string) (string, bool) { return "allowed", true },
		OnPRWatchEvent:  deliver,
	}
}

func TestWatchLostReceiptReplaysSameNoticeBeforeNewResult(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one", "two")
	sha := "A"
	attempts := make(map[string]int)
	var visible []string
	lost := errors.New("lost receipt")
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		return pollResponse(rollupResponse(sha)), nil
	}, func(ev PRWatchEvent) error {
		if ev.NoticeID == "" {
			t.Fatal("missing notice key")
		}
		attempts[ev.NoticeID]++
		if attempts[ev.NoticeID] == 1 {
			visible = append(visible, ev.SessionID+ev.CurrentStatus.HeadSHA)
		}
		if len(visible) == 1 {
			return lost
		}
		return nil
	})
	rt := NewRuntime(cfg)
	if n, err := rt.PollOnce(t.Context()); !errors.Is(err, lost) || n != 1 {
		t.Fatalf("first poll got %d, %v", n, err)
	}
	refs, err := idx.ListAllPRSessionRefs()
	if err != nil || len(refs) != 2 || refs[0].Watch.Pending == nil || refs[0].Watch.DeliveredSignature != "" || refs[1].Watch.DeliveredSignature == "" {
		t.Fatalf("receipt state %+v, %v", refs, err)
	}
	rt = NewRuntime(cfg)
	sha = "B"
	if n, err := rt.PollOnce(t.Context()); err != nil || n != 2 {
		t.Fatalf("restart got %d, %v", n, err)
	}
	sha = "A"
	if n, err := rt.PollOnce(t.Context()); err != nil || n != 2 {
		t.Fatalf("new revision got %d, %v", n, err)
	}
	if !slices.Equal(visible, []string{"oneA", "twoA", "oneB", "twoB", "oneA", "twoA"}) {
		t.Fatalf("visible notices after lost receipt and A-B-A got %v", visible)
	}
}

func TestWatchScopedReadsAndRevocation(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one", "two")
	token := "account-a"
	var events []string
	revoked := false
	cfg := watchRuntimeConfig(idx, func(req *http.Request) (*http.Response, error) {
		if revoked {
			token = ""
		}
		return pollResponse(rollupResponse(strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer "))), nil
	}, func(ev PRWatchEvent) error {
		events = append(events, ev.CurrentStatus.HeadSHA)
		token = "account-b"
		return nil
	})
	cfg.ResolveCLIToken = func(context.Context, string) (string, bool) { return token, token != "" }
	rt := NewRuntime(cfg)
	if n, err := rt.PollOnce(t.Context()); err != nil || n != 2 || !slices.Equal(events, []string{"account-a", "account-b"}) {
		t.Fatalf("different authorization scopes got %d updates, %v, %v", n, events, err)
	}
	revoked = true
	if n, err := rt.PollOnce(t.Context()); err == nil || n != 0 || len(events) != 2 {
		t.Fatalf("revoked token produced %d updates, %v, %v", n, events, err)
	}
}

func TestWatchIgnoresLateResponseAfterDetach(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one")
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		if err := idx.DeletePRSessionRef("one", "https://github.com/org/repo/pull/1"); err != nil {
			return nil, err
		}
		return pollResponse(`{"data":{"repository":{"pullRequest":{"state":"MERGED","merged":true,"headRefOid":"head","baseRefName":"main"}}}}`), nil
	}, func(PRWatchEvent) error { t.Fatal("notice after detach"); return nil })
	cfg.OnPRMerged = func(string, PRRef, string) { t.Fatal("sync after detach") }
	if n, err := NewRuntime(cfg).PollOnce(t.Context()); err != nil || n != 0 {
		t.Fatalf("late response got %d, %v", n, err)
	}
}

func TestWatchRetainsSubscribersOnReadFailureAndIsolatesManualChanges(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one", "two")
	offline := true
	events := 0
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		if offline {
			return nil, errors.New("offline")
		}
		return pollResponse(rollupResponse("head")), nil
	}, func(PRWatchEvent) error { events++; return nil })
	rt := NewRuntime(cfg)
	if n, err := rt.PollOnce(t.Context()); err == nil || n != 0 || events != 0 {
		t.Fatalf("offline poll got %d, %d events, %v", n, events, err)
	}
	offline = false
	for _, sid := range []string{"one", "two"} {
		st := PRStatus{HeadSHA: "head", State: "OPEN", ChecksState: checksUnknown}
		st.Signature = ComputePRSignature(st)
		prev, changed, err := rt.recordToolObservation(sid, "github.com/org/repo#1", st)
		if err != nil || !changed || prev != "" {
			t.Fatalf("first manual observation for %s got %s, %t, %v", sid, prev, changed, err)
		}
	}
	if n, err := rt.PollOnce(t.Context()); err != nil || n != 2 || events != 2 {
		t.Fatalf("manual reads hid updates, got %d, %d events, %v", n, events, err)
	}
}

func TestWatchStartupReconcilesWithoutMergeSync(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one")
	notices := make(chan PRWatchEvent, 1)
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		return pollResponse(`{"data":{"repository":{"pullRequest":{"state":"MERGED","merged":true,"headRefOid":"head","baseRefName":"main"}}}}`), nil
	}, func(ev PRWatchEvent) error { notices <- ev; return nil })
	cfg.OnPRMerged = func(string, PRRef, string) { t.Error("startup triggered merge sync") }
	rt := NewRuntime(cfg)
	if err := rt.Start(t.Context(), nil, nil); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rt.Stop() }()
	select {
	case ev := <-notices:
		if !ev.CurrentStatus.Merged || ev.SessionID != "one" {
			t.Fatalf("unexpected startup result %+v", ev)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("startup did not evaluate existing subscriber")
	}
}

func TestWatchDetachDuringNotificationPreventsMergeSync(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one")
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		return pollResponse(`{"data":{"repository":{"pullRequest":{"state":"MERGED","merged":true,"headRefOid":"head","baseRefName":"main"}}}}`), nil
	}, func(ev PRWatchEvent) error {
		return idx.DeletePRSessionRef(ev.SessionID, ev.Ref.URL)
	})
	cfg.OnPRMerged = func(string, PRRef, string) { t.Fatal("sync after detach") }
	rt := NewRuntime(cfg)
	rt.applyConfig(map[string]string{"auto_sync_merged": "true"}, nil)
	if _, err := rt.pollWatches(t.Context(), explicitSync); err != nil {
		t.Fatal(err)
	}
}

func TestConcurrentWatchSweepsCommitOnce(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one")
	events := make(chan PRWatchEvent, 2)
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		return pollResponse(rollupResponse("head")), nil
	}, func(ev PRWatchEvent) error { events <- ev; return nil })
	rt := NewRuntime(cfg)
	start := make(chan struct{})
	done := make(chan error, 2)
	for range 2 {
		go func() {
			<-start
			_, err := rt.PollOnce(t.Context())
			done <- err
		}()
	}
	close(start)
	for range 2 {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
	if len(events) != 1 {
		t.Fatalf("concurrent sweeps delivered %d notices", len(events))
	}
}

func TestWatchPollAndScheduledPermissions(t *testing.T) {
	for _, tc := range []struct {
		setting, mode, sync string
		want                int
	}{
		{passiveWatch, passiveWatch, "true", 0},
		{activeWatch, passiveWatch, "true", 0},
		{passiveWatch, activeWatch, "true", 0},
		{activeWatch, activeWatch, "false", 0},
		{activeWatch, activeWatch, "", 0},
		{activeWatch, activeWatch, "true", 1},
	} {
		idx := watchIndex(t)
		attachWatch(t, idx, "one")
		refs, err := idx.ListPRSessionRefs("one")
		if err != nil || len(refs) != 1 {
			t.Fatal(err)
		}
		ref := refs[0]
		ref.Mode = tc.mode
		if err = idx.PutPRSessionRef(ref); err != nil {
			t.Fatal(err)
		}
		syncs := 0
		cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
			return pollResponse(`{"data":{"repository":{"pullRequest":{"state":"MERGED","merged":true,"headRefOid":"head","baseRefName":"main"}}}}`), nil
		}, func(PRWatchEvent) error { return nil })
		cfg.OnPRMerged = func(string, PRRef, string) { syncs++ }
		rt := NewRuntime(cfg)
		rt.applyConfig(map[string]string{"auto_sync_merged": tc.sync, "pr_watch_mode": tc.setting}, nil)
		if _, err = rt.PollOnce(t.Context()); err != nil || syncs != 0 {
			t.Fatalf("poll changed a checkout with %v: %v", tc, err)
		}
		for range 2 {
			if _, err = rt.pollWatches(t.Context(), scheduledRefresh); err != nil || syncs != tc.want {
				t.Fatalf("scheduled refresh with %v: %d, %v", tc, syncs, err)
			}
		}
	}
}

func TestWatchPendingNoticeRetainsOriginalMode(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "one")
	var first PRWatchEvent
	lost := errors.New("receipt lost")
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		return pollResponse(rollupResponse("A")), nil
	}, func(ev PRWatchEvent) error {
		if first.NoticeID == "" {
			first = ev
			return lost
		}
		if first.NoticeID != ev.NoticeID || first.Mode != ev.Mode {
			t.Fatalf("retry changed its content: %+v, %+v", first, ev)
		}
		return nil
	})
	rt := NewRuntime(cfg)
	if _, err := rt.PollOnce(t.Context()); !errors.Is(err, lost) {
		t.Fatal(err)
	}
	refs, err := idx.ListPRSessionRefs("one")
	if err != nil || len(refs) != 1 {
		t.Fatal(err)
	}
	refs[0].Mode = activeWatch
	if err = idx.PutPRSessionRef(refs[0]); err != nil {
		t.Fatal(err)
	}
	if n, err := rt.PollOnce(t.Context()); err != nil || n != 1 {
		t.Fatal(n, err)
	}
}
