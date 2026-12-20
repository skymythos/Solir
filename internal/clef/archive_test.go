package clef

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestClefSessionAndProjectArchiveHandlers(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	sessStore, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Sessions:  sessStore,
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

	ctx := context.Background()
	peer := &peerConn{}

	createSessRaw, _ := proto.Marshal(&clefpb.CreateSessionRequest{Title: "Archive Chat"})
	sessMsg, err := gw.opSessionCreate(ctx, peer, &clefpb.RpcRequest{ReqId: "1", Payload: createSessRaw})
	if err != nil {
		t.Fatal(err)
	}
	sess := sessMsg.(*clefpb.Session)

	archSessRaw, _ := proto.Marshal(&clefpb.SetSessionArchivedRequest{SessionId: sess.GetId(), Archived: true})
	archSessMsg, err := gw.opSessionSetArchived(ctx, peer, &clefpb.RpcRequest{ReqId: "2", Payload: archSessRaw})
	if err != nil || !archSessMsg.(*clefpb.Session).GetArchived() {
		t.Fatalf("opSessionSetArchived(true) failed: msg=%+v err=%v", archSessMsg, err)
	}

	gw.stateMu.Lock()
	gw.projectsMeta["proj-1"] = &clefpb.Project{Id: "proj-1", Name: "Demo", Dir: userHome, Branch: "main"}
	gw.stateMu.Unlock()

	archProjRaw, _ := proto.Marshal(&clefpb.SetProjectArchivedRequest{ProjectId: "proj-1", Archived: true})
	archProjMsg, err := gw.opProjectSetArchived(ctx, peer, &clefpb.RpcRequest{ReqId: "3", Payload: archProjRaw})
	if err != nil || !archProjMsg.(*clefpb.Project).GetArchived() {
		t.Fatalf("opProjectSetArchived(true) failed: msg=%+v err=%v", archProjMsg, err)
	}
}

func createAndArchiveTestSession(
	t *testing.T,
	gw *Gateway,
	ctx context.Context,
	peer *peerConn,
	title string,
	archived bool,
) string {
	t.Helper()
	createRaw, err := proto.Marshal(&clefpb.CreateSessionRequest{Title: title})
	if err != nil {
		t.Fatal(err)
	}
	msg, err := gw.opSessionCreate(ctx, peer, &clefpb.RpcRequest{ReqId: "create-" + title, Payload: createRaw})
	if err != nil {
		t.Fatal(err)
	}
	sid := msg.(*clefpb.Session).GetId()
	if gw.cfg.Sessions != nil {
		if _, _, appErr := gw.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID:      sid,
			Title:          title,
			CLI:            "claude",
			Type:           "chat.prompt",
			IdempotencyKey: "init-" + sid,
			Payload:        map[string]any{"role": "user", "content": "hi"},
		}); appErr != nil {
			t.Fatal(appErr)
		}
	}
	if !archived {
		return sid
	}
	archRaw, err := proto.Marshal(&clefpb.SetSessionArchivedRequest{SessionId: sid, Archived: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gw.opSessionSetArchived(ctx, peer, &clefpb.RpcRequest{ReqId: "arch-" + sid, Payload: archRaw}); err != nil {
		t.Fatal(err)
	}
	return sid
}

func TestClefSessionPurgeArchivedHandler(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	sessStore, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Sessions:  sessStore,
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

	ctx := context.Background()
	peer := &peerConn{}

	activeID := createAndArchiveTestSession(t, gw, ctx, peer, "Active Chat", false)
	arch1ID := createAndArchiveTestSession(t, gw, ctx, peer, "Archived One", true)
	arch2ID := createAndArchiveTestSession(t, gw, ctx, peer, "Archived Two", true)
	arch3ID := createAndArchiveTestSession(t, gw, ctx, peer, "Archived Three", true)

	selRaw, err := proto.Marshal(&clefpb.PurgeArchivedSessionsRequest{SessionIds: []string{arch1ID, activeID}})
	if err != nil {
		t.Fatal(err)
	}
	selMsg, err := gw.opSessionPurgeArchived(ctx, peer, &clefpb.RpcRequest{ReqId: "purge-1", Payload: selRaw})
	if err != nil {
		t.Fatalf("selective opSessionPurgeArchived failed: %v", err)
	}
	selRes := selMsg.(*clefpb.WorkspaceRemoval)
	if len(selRes.GetDeletedSessionIds()) != 1 || selRes.GetDeletedSessionIds()[0] != arch1ID {
		t.Fatalf("expected only %s deleted, got %v", arch1ID, selRes.GetDeletedSessionIds())
	}
	if gw.sessionSnapshot(activeID) == nil || gw.sessionSnapshot(arch2ID) == nil || gw.sessionSnapshot(arch1ID) != nil {
		t.Fatalf("unexpected session snapshots after selective purge")
	}

	wsRaw, err := proto.Marshal(&clefpb.PurgeArchivedSessionsRequest{SessionIds: []string{"  "}})
	if err != nil {
		t.Fatal(err)
	}
	wsMsg, err := gw.opSessionPurgeArchived(ctx, peer, &clefpb.RpcRequest{ReqId: "purge-ws", Payload: wsRaw})
	if err != nil {
		t.Fatalf("whitespace opSessionPurgeArchived failed: %v", err)
	}
	if len(wsMsg.(*clefpb.WorkspaceRemoval).GetDeletedSessionIds()) != 0 {
		t.Fatalf("expected 0 deleted for whitespace-only session_ids")
	}

	allRaw, err := proto.Marshal(&clefpb.PurgeArchivedSessionsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	allMsg, err := gw.opSessionPurgeArchived(ctx, peer, &clefpb.RpcRequest{ReqId: "purge-all", Payload: allRaw})
	if err != nil {
		t.Fatalf("purge-all opSessionPurgeArchived failed: %v", err)
	}
	allDeleted := allMsg.(*clefpb.WorkspaceRemoval).GetDeletedSessionIds()
	if len(allDeleted) != 2 {
		t.Fatalf("expected 2 remaining archived sessions deleted (%s, %s), got %v", arch2ID, arch3ID, allDeleted)
	}
	if gw.sessionSnapshot(activeID) == nil {
		t.Fatalf("expected active session %s to remain", activeID)
	}
	if gw.sessionSnapshot(arch2ID) != nil || gw.sessionSnapshot(arch3ID) != nil {
		t.Fatalf("expected archived sessions %s and %s removed", arch2ID, arch3ID)
	}
	sums := sessStore.ListSummaries()
	if len(sums) != 1 || sums[0].ID != activeID {
		t.Fatalf("expected only %s in sessionlog, got %+v", activeID, sums)
	}

	reopenedGW, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Sessions:  sessStore,
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reopenedGW.Close() }()
	if reopenedGW.sessionSnapshot(activeID) == nil || reopenedGW.sessionSnapshot(arch2ID) != nil || reopenedGW.sessionSnapshot(arch3ID) != nil {
		t.Fatalf("persisted state did not reflect purged archived sessions")
	}
}

func newOwnershipProject(t *testing.T, g *Gateway, dir string) *clefpb.Project {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	msg, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	return msg.(*clefpb.Project)
}

func TestOnlyRecordedMainSessionCanCoordinateProject(t *testing.T) {
	g, home := newWave2BGateway(t, nil)
	project := newOwnershipProject(t, g, filepath.Join(home, "project"))
	main := project.GetMainSessionId()
	pid := project.GetId()
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: pid})
	if err != nil {
		t.Fatal(err)
	}
	if err := g.authorizeCoordinatorSessionScope(pid, main, "project_dispatch_thread"); err != nil {
		t.Fatal(err)
	}
	if err := g.authorizeCoordinatorSessionScope(pid, child.GetId(), "project_dispatch_thread"); err == nil {
		t.Error("ordinary session received project coordinator authority")
	}
	threads := g.collectSessionThreads(t.Context(), pid)
	if len(threads) != 1 || threads[0].GetId() != child.GetId() {
		t.Errorf("wrong threads: %v", threads)
	}
	if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED, &clefpb.SetSessionArchivedRequest{SessionId: main, Archived: true}); err == nil {
		t.Error("archived project main without project")
	}
	if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_DELETE, &clefpb.DeleteSessionRequest{SessionId: main}); err == nil {
		t.Error("deleted project main without project")
	}
}

func TestSessionRejectsUnrelatedOrArchivedProjects(t *testing.T) {
	g, home := newWave2BGateway(t, nil)
	p := newOwnershipProject(t, g, filepath.Join(home, "one"))
	q := newOwnershipProject(t, g, filepath.Join(home, "two"))
	if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_PROJECT_SET_ARCHIVED, &clefpb.SetProjectArchivedRequest{ProjectId: q.GetId(), Archived: true}); err != nil {
		t.Fatal(err)
	}
	for _, in := range []*clefpb.CreateSessionRequest{
		{ProjectId: "missing"},
		{ProjectId: p.GetId(), ParentSessionId: "missing"},
		{ProjectId: p.GetId(), ParentSessionId: q.GetMainSessionId()},
		{ProjectId: q.GetId()},
	} {
		if _, err := g.createSessionInternal(t.Context(), in); err == nil {
			t.Errorf("accepted invalid session %v", in)
		}
	}
	if _, err := g.activeSession(q.GetMainSessionId()); err == nil {
		t.Error("archived project is executable")
	}
}

func TestDeletingProjectRemovesOnlyItsOwnSessionsAndGrants(t *testing.T) {
	g, home := newWave2BGateway(t, nil)
	standalone := createAndArchiveTestSession(t, g, t.Context(), &peerConn{}, "ordinary", false)
	for _, pid := range []string{"  ", "unknown"} {
		if _, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_PROJECT_DELETE, &clefpb.DeleteProjectRequest{ProjectId: pid}); err == nil {
			t.Errorf("deleted invalid project %q", pid)
		}
	}
	p := newOwnershipProject(t, g, filepath.Join(home, "project"))
	sid := p.GetMainSessionId()
	if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, ProjectID: p.GetId(), Type: "message"}); err != nil {
		t.Fatal(err)
	}
	events, stop := g.cfg.Bus.Subscribe()
	defer stop()
	result, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_PROJECT_DELETE, &clefpb.DeleteProjectRequest{ProjectId: p.GetId()})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-events:
		var removal clefpb.WorkspaceRemoval
		if err := proto.Unmarshal(ev.RawProto, &removal); err != nil {
			t.Fatal(err)
		}
		if ev.DeltaOp != int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_WORKSPACE_ITEMS_REMOVED) || !proto.Equal(&removal, result) || removal.GetDeletedProjectId() != p.GetId() || len(removal.GetDeletedSessionIds()) != 1 || removal.GetDeletedSessionIds()[0] != sid {
			t.Fatalf("incomplete deletion event: %v", &removal)
		}
	default:
		t.Fatal("missing deletion event")
	}
	if g.sessionSnapshot(standalone) == nil || g.sessionSnapshot(sid) != nil {
		t.Error("deleted the wrong sessions")
	}
	for _, sum := range g.cfg.Sessions.ListSummaries() {
		if sum.ID == sid {
			t.Error("deleted project is still searchable")
		}
	}
	if g.cfg.Policy.IsPathWithinAllowedScope(p.GetDir()) {
		t.Error("deleted project still grants path access")
	}
}

func TestExplicitArchiveBelongsToSessionMetadata(t *testing.T) {
	home, user := t.TempDir(), t.TempDir()
	g := openStageATestGateway(t, home, user)
	sid := createAndArchiveTestSession(t, g, t.Context(), &peerConn{}, "Archived", true)
	if err := g.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := openStageATestGateway(t, home, user)
	defer func() {
		if err := reopened.Close(); err != nil {
			t.Error(err)
		}
	}()
	if !reopened.sessionSnapshot(sid).GetArchived() {
		t.Fatal("lost archive selection")
	}
	if _, err := invokeDirectOp(t, reopened, clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED, &clefpb.SetSessionArchivedRequest{SessionId: sid}); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.activeSession(sid); err != nil {
		t.Fatal(err)
	}
}
