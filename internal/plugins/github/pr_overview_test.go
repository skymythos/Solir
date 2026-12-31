package github

import (
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestWatchProjectsOneReadAcrossThreadsWithoutNewNotices(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "first", "second")
	reads, notices, captures := 0, 0, 0
	var observations []clefpb.ThreadPullRequest_Phase
	payload := `"isDraft":false,"reviewDecision":"APPROVED"`
	cfg := watchRuntimeConfig(idx, func(req *http.Request) (*http.Response, error) {
		reads++
		if captures != reads*2 {
			t.Fatal("all subscriptions must capture their current run before the shared read")
		}
		query, err := io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
		for _, field := range []string{"isDraft", "isInMergeQueue", "autoMergeRequest", "reviewDecision"} {
			if !strings.Contains(string(query), field) {
				t.Fatalf("missing %s", field)
			}
		}
		return pollResponse(strings.Replace(rollupResponse("abc"), `"state":"OPEN"`, `"state":"OPEN",`+payload, 1)), nil
	}, func(PRWatchEvent) error {
		notices++
		return nil
	})
	cfg.ObserveThread = func(string) ThreadObserver {
		captures++
		return func(_ string, st PRStatus) { observations = append(observations, st.ThreadPhase()) }
	}
	r := NewRuntime(cfg)
	if n, err := r.PollOnce(t.Context()); err != nil || n != 2 {
		t.Fatalf("first watch: %d %v", n, err)
	}
	payload += `,"autoMergeRequest":{"enabledAt":"2026-10-01T00:00:00Z"}`
	if n, err := r.PollOnce(t.Context()); err != nil || n != 0 {
		t.Fatalf("phase-only watch: %d %v", n, err)
	}
	unknown, landing := clefpb.ThreadPullRequest_PHASE_UNSPECIFIED, clefpb.ThreadPullRequest_PHASE_LANDING
	if reads != 2 || notices != 2 || !slices.Equal(observations, []clefpb.ThreadPullRequest_Phase{unknown, unknown, landing, landing}) {
		t.Fatalf("reads=%d notices=%d observations=%v", reads, notices, observations)
	}
}

func TestWatchProjectPhaseRequiresAffirmativeFacts(t *testing.T) {
	draft, ready := true, false
	for _, tc := range []struct {
		value PRStatus
		want  clefpb.ThreadPullRequest_Phase
	}{
		{PRStatus{State: githubOpen, draft: &draft, inMergeQueue: true}, 0},
		{PRStatus{State: githubOpen, ReviewDecision: "APPROVED", autoMerge: true}, 0},
		{PRStatus{State: githubOpen, draft: &ready, ReviewDecision: "CHANGES_REQUESTED"}, 0},
		{PRStatus{State: githubOpen, draft: &ready, ReviewDecision: "REVIEW_REQUIRED"}, clefpb.ThreadPullRequest_PHASE_REVIEW},
		{PRStatus{State: githubOpen, draft: &ready, inMergeQueue: true}, clefpb.ThreadPullRequest_PHASE_LANDING},
		{PRStatus{State: githubMerged, Merged: true}, clefpb.ThreadPullRequest_PHASE_MERGED},
		{PRStatus{State: githubMerged}, 0},
	} {
		if phase := tc.value.ThreadPhase(); phase != tc.want {
			t.Fatalf("phase for %+v = %v, want %v", tc.value, phase, tc.want)
		}
	}
}

func TestWatchProjectIgnoresDetachDuringRead(t *testing.T) {
	idx := watchIndex(t)
	attachWatch(t, idx, "first")
	cfg := watchRuntimeConfig(idx, func(*http.Request) (*http.Response, error) {
		return pollResponse(rollupResponse("abc")), idx.DeletePRSessionRef("first", "https://github.com/org/repo/pull/1")
	}, nil)
	cfg.ObserveThread = func(string) ThreadObserver {
		return func(string, PRStatus) { t.Fatal("observation after detach") }
	}
	if _, err := NewRuntime(cfg).PollOnce(t.Context()); err != nil {
		t.Fatal(err)
	}
}
