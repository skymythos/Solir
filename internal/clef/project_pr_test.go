package clef

import (
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	ghplugin "github.com/SkyMythos-ai/skybot/internal/plugins/github"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func requireObservedPR(t *testing.T, g *Gateway, sid string) *clefpb.ThreadPullRequest {
	t.Helper()
	requests := requireSessionSnapshot(t, g, sid).ThreadPullRequests
	if len(requests) != 1 || requests[0] == nil {
		t.Fatalf("expected one pull request for session %q, got %v", sid, requests)
	}
	return requests[0]
}

func TestProjectPRFollowsTheCapturedRunAcrossSessionSnapshots(t *testing.T) {
	f := newReviewFixture(t)
	g, sid := f.gateway, f.thread.Id
	url := "https://github.com/org/repo/pull/1"
	g.updateSessionBoundPRs(sid, []string{url})
	selectRun := func(run string) ghplugin.ThreadObserver {
		g.runStateMu.Lock()
		g.sessionActivity[sid] = sessionActivity{runID: run, status: sessionlog.RunDone}
		g.runStateMu.Unlock()
		observe := g.observeThreadPR(sid)
		if observe == nil {
			t.Fatal("missing thread observer")
		}
		return observe
	}
	merged := ghplugin.PRStatus{State: "MERGED", Merged: true, HeadSHA: "first"}
	old := selectRun("first")
	first := requireSessionSnapshot(t, g, sid)
	old(url, merged)
	seen := requireSessionSnapshot(t, g, sid)
	if len(seen.ThreadPullRequests) != 1 || seen.ThreadPullRequests[0].GetPhase() != clefpb.ThreadPullRequest_PHASE_MERGED {
		t.Fatalf("missing merged observation: %v", seen.ThreadPullRequests)
	}
	old(url, merged)
	if first.UpdatedAt != seen.UpdatedAt || !proto.Equal(seen, requireSessionSnapshot(t, g, sid)) {
		t.Fatal("a poll moved the inactivity clock")
	}
	fresh := selectRun("second")
	fresh(url, merged)
	merged.HeadSHA = "second"
	old(url, merged)
	if pr := requireObservedPR(t, g, sid); pr.RunId != "first" || pr.HeadSha != "first" {
		t.Fatalf("stale observation moved to another run: %v", pr)
	}
	fresh(url, merged)
	if pr := requireObservedPR(t, g, sid); pr.RunId != "second" || pr.HeadSha != "second" {
		t.Fatalf("new head did not bind to the new run: %v", pr)
	}
	g.updateSessionBoundPRs(sid, nil)
	fresh(url, merged)
	if len(requireSessionSnapshot(t, g, sid).ThreadPullRequests) != 0 {
		t.Fatal("detached pull request returned")
	}
	if g.observeThreadPR(f.thread.ParentSessionId) != nil {
		t.Fatal("project conversation accepted a worker observation")
	}
}
