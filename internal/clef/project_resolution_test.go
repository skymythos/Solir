package clef

import (
	"encoding/json"
	"os"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

const markThread = clefpb.ClefOp_CLEF_OP_PROJECT_RESOLVE_THREAD

func resolutionRequest(s *clefpb.Session) *clefpb.ResolveThreadRequest {
	return &clefpb.ResolveThreadRequest{ProjectId: s.ProjectId, ParentSessionId: s.ParentSessionId, SessionId: s.Id, Resolved: true}
}

func TestProjectResolutionUsesVersionedDurableSession(t *testing.T) {
	f := newReviewFixture(t)
	request := resolutionRequest(f.thread)
	var first clefpb.Session
	callGatewayTestRPC(t, f.client, "resolve", markThread, request, &first)
	resolved := first.GetThreadResolution()
	if resolved == nil || resolved.Version != 1 || !resolved.Resolved || resolved.ChangedAtMs <= 0 {
		t.Fatalf("missing resolution: %v", resolved)
	}
	if _, err := invokeDirectOp(t, f.gateway, markThread, request); err == nil {
		t.Fatal("stale write to the same run was accepted")
	}
	request.ExpectedVersion, request.Resolved = 1, false
	var second clefpb.Session
	callGatewayTestRPC(t, f.client, "reopen", markThread, request, &second)
	if r := second.GetThreadResolution(); r == nil || r.Version != 2 || r.Resolved || r.ChangedAtMs < resolved.ChangedAtMs {
		t.Fatalf("invalid reopen: %v", r)
	}
	data, err := os.ReadFile(f.gateway.stateMetaPath())
	if err != nil {
		t.Fatal(err)
	}
	var disk persistedGatewayState
	if err := json.Unmarshal(data, &disk); err != nil {
		t.Fatal(err)
	}
	for _, s := range disk.Sessions {
		if s.Id == second.Id && proto.Equal(s.ThreadResolution, second.ThreadResolution) {
			return
		}
	}
	t.Fatal("missing persisted resolution in the restart snapshot")
}

func TestProjectResolutionRejectsOtherProjectOrRun(t *testing.T) {
	f := newReviewFixture(t)
	for _, edit := range []func(*clefpb.ResolveThreadRequest){
		func(in *clefpb.ResolveThreadRequest) { in.ProjectId = "other" },
		func(in *clefpb.ResolveThreadRequest) { in.ParentSessionId = "other" },
		func(in *clefpb.ResolveThreadRequest) { in.SessionId = in.ParentSessionId },
		func(in *clefpb.ResolveThreadRequest) { in.RunId = "earlier" },
	} {
		request := resolutionRequest(f.thread)
		edit(request)
		if _, err := invokeDirectOp(t, f.gateway, markThread, request); err == nil {
			t.Fatalf("invalid request accepted: %v", request)
		}
	}
	g, sid := f.gateway, f.thread.Id
	editFixtureSession(t, g, sid, func(s *clefpb.Session) { s.PendingApproval = true })
	if _, err := invokeDirectOp(t, g, markThread, resolutionRequest(f.thread)); err == nil {
		t.Fatal("pending decision hidden by a resolution")
	}
	editFixtureSession(t, g, sid, func(s *clefpb.Session) { s.PendingApproval = false })
	g.runStateMu.Lock()
	g.sessionActivity[sid] = sessionActivity{runID: "working", status: sessionlog.RunRunning}
	g.runStateMu.Unlock()
	request := resolutionRequest(f.thread)
	request.RunId = "working"
	if _, err := invokeDirectOp(t, g, markThread, request); err == nil || requireSessionSnapshot(t, g, sid).ThreadResolution != nil {
		t.Fatal("active thread hidden by a resolution")
	}
}

func TestProjectResolutionStorageFailureStaysVisible(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	path := g.stateMetaPath()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Remove(path); err != nil {
			t.Error(err)
		}
	})
	if _, err := invokeDirectOp(t, g, markThread, resolutionRequest(f.thread)); err == nil {
		t.Fatal("storage failure returned success")
	}
	if requireSessionSnapshot(t, g, f.thread.Id).ThreadResolution != nil {
		t.Fatal("storage failure hid the thread")
	}
}
