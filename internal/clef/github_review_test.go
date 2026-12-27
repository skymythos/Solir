package clef

import (
	"errors"
	"strings"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects/pullrequest"
)

func TestConversationWorkbenchAuthority(t *testing.T) {
	local := recoveryPeer().peer
	agent := local
	agent.Principal.Kind = "agent"
	paired := local
	paired.Transport = "iroh-p2p"
	paired.DevicePubKeyHex = "paired-test-device"
	for _, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_SESSION_SELECT_RESPONSE,
		clefpb.ClefOp_CLEF_OP_SESSION_NOTES,
		clefpb.ClefOp_CLEF_OP_SESSION_GOAL,
		clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_RECOVER,
		clefpb.ClefOp_CLEF_OP_SESSION_PROCESSES,
		clefpb.ClefOp_CLEF_OP_GITHUB_PR_REVIEW,
	} {
		if _, _, _, ok := AuthorizeOp(paired, op); ok || threadOperationEnabled(paired, op) {
			t.Fatalf("paired peer accepted for %v", op)
		}
		if !threadOperationEnabled(local, op) || threadOperationEnabled(agent, op) {
			t.Fatalf("incorrect principal boundary for %v", op)
		}
	}
	if threadOperationEnabled(local, clefpb.ClefOp_CLEF_OP_GITHUB_PR_CREATE) {
		t.Fatal("review permission allowed pull request creation")
	}
}

func TestGitHubReviewActionBoundary(t *testing.T) {
	for _, tc := range []struct {
		action, thread, body string
		ok                   bool
	}{
		{"load", "", "", true},
		{"files", "", "", true},
		{"files", "thread", "", false},
		{"files", "", "comment", false},
		{"reply", "thread", " reply ", true},
		{"reply", "thread", " ", false},
		{"reply", "", "reply", false},
		{"reply", "thread", strings.Repeat("a", 65537), false},
		{"resolve", "thread", "", true},
		{"reopen", "thread", "", true},
		{"resolve", "thread", "comment", false},
		{"merge", "thread", "", false},
		{"push", "thread", "", false},
		{"delete", "thread", "", false},
		{"edit", "thread", "replacement", false},
	} {
		a, err := reviewAction(&clefpb.GitHubReviewRequest{Action: tc.action, Number: 42, Revision: strings.Repeat("a", 64), ThreadId: tc.thread, Body: tc.body})
		if tc.ok && err != nil {
			t.Fatalf("rejected %q: %v", tc.action, err)
		}
		if !tc.ok && !errors.Is(err, pullrequest.ErrReviewForbidden) {
			t.Fatalf("unexpected result for %q: %v", tc.action, err)
		}
		if tc.ok && a.Body != strings.TrimSpace(tc.body) {
			t.Fatal("changed comment")
		}
	}
}

func TestGitHubReviewPinsThreadSideAndPatch(t *testing.T) {
	r := &pullrequest.GitHubReview{
		FilesLoaded: true,
		Threads: []pullrequest.GitHubReviewThread{
			{ID: "left", Path: "old", OriginalLine: 5, DiffSide: "LEFT", IsOutdated: true},
			{ID: "right", Path: "new", Line: 6, DiffSide: "RIGHT"},
		},
		Files: []pullrequest.GitHubReviewFile{{Path: "new", PreviousPath: "old", Patch: "@@ -5 +6 @@\n-old\n+new"}},
	}
	got := reviewResponse(r)
	if !got.FilesLoaded || got.Files[0].Patch != r.Files[0].Patch || got.Files[0].PreviousPath != "old" {
		t.Fatal(got.Files)
	}
	if !got.Threads[0].LeftSide || got.Threads[0].Line != 5 || !got.Threads[0].Outdated || got.Threads[1].LeftSide || got.Threads[1].Line != 6 {
		t.Fatal(got.Threads)
	}
}
