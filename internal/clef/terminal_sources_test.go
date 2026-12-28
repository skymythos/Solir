package clef

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func secondLocalCopy(t *testing.T, f reviewFixture) *clefpb.Session {
	t.Helper()
	repo := filepath.Join(filepath.Dir(f.repo), "second-project")
	initGatewayGitRepo(t, repo)
	var project clefpb.Project
	callGatewayTestRPC(t, f.client, "create-2", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Name: "Workbench", Dir: repo, CoordinatorTool: "codex"}, &project)
	gw := f.gateway
	pid := project.GetId()
	var status clefpb.GitStatusResponse
	callGatewayTestRPC(t, f.client, "inspect-2", clefpb.ClefOp_CLEF_OP_GIT_STATUS, &clefpb.GitStatusRequest{ProjectId: pid, InspectBaseline: true}, &status)
	sess, err := gw.createLocalThread(t.Context(), &clefpb.CreateSessionRequest{ProjectId: pid, ToolId: "codex", ParentSessionId: project.GetMainSessionId()}, "backend")
	if err != nil {
		t.Fatal(err)
	}
	ready, err := gw.preparePromptWorkspace(t.Context(), sess, &clefpb.SendPromptRequest{WorkspaceMode: "write", BaselineMode: "current", BaselineRevision: status.GetBaselineRevision()})
	if err != nil {
		t.Fatal(err)
	}
	return ready
}

func TestTerminalSourcesVerifyEveryRoot(t *testing.T) {
	f := newReviewFixture(t)
	second := secondLocalCopy(t, f)
	g := f.gateway
	sid, pid := f.thread.GetId(), f.thread.GetProjectId()
	req := &clefpb.TerminalSourcesRequest{ProjectId: pid, SessionId: sid, Action: "list"}
	const op = clefpb.ClefOp_CLEF_OP_TERMINAL_SOURCES
	peer := f.peer
	peer.Transport = "iroh-p2p"
	if threadOperationEnabled(peer, op) || peerCanReceivePTYOutput(peer, sandbox.PtyLinkedOutput) {
		t.Fatal("paired peer enabled")
	}
	var dirs clefpb.TerminalSourcesResponse
	callGatewayTestRPC(t, f.client, "roots", op, req, &dirs)
	if len(dirs.GetRoots()) != 1 || len(dirs.GetAvailable()) != 1 || dirs.GetAvailable()[0].GetSessionId() != second.GetId() {
		t.Fatalf("initial roots: %v", &dirs)
	}
	req.Action = "add"
	req.SourceId = sid
	root := f.thread.GetWorktreePath()
	if err := os.Symlink(f.repo, filepath.Join(root, "shared")); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"../", "shared", ".git", "missing", "/tmp"} {
		req.Folder = p
		if _, err := invokePeerOp(t, g, f.peer, op, req); err == nil {
			t.Fatalf("accepted %q", p)
		}
	}
	req.Folder = "Client app"
	if err := os.Mkdir(filepath.Join(root, req.Folder), 0700); err != nil {
		t.Fatal(err)
	}
	callGatewayTestRPC(t, f.client, "folder", op, req, &dirs)
	if len(dirs.GetRoots()) != 2 || dirs.GetRoots()[1].GetFolder() != req.Folder {
		t.Fatal("missing folder")
	}
	req.Folder = ""
	req.SourceId = g.projectSnapshot(pid).GetMainSessionId()
	if _, err := invokePeerOp(t, g, f.peer, op, req); err == nil {
		t.Fatal("main project accepted")
	}
	req.SourceId = second.GetId()
	callGatewayTestRPC(t, f.client, "link", op, req, &dirs)
	callGatewayTestRPC(t, f.client, "link-again", op, req, &dirs)
	if len(dirs.GetRoots()) != 3 || len(dirs.GetAvailable()) != 0 || dirs.GetGeneration() != 2 {
		t.Fatal("duplicate or lost root")
	}
	selection := &clefpb.PtySpawnRequest{OwnerSessionId: sid, ProjectId: pid, Cwd: f.repo, SourceKey: dirs.GetRoots()[2].GetKey()}
	if _, err := g.selectedTerminalDirectory(selection); err == nil {
		t.Fatal("trusted a caller path")
	}
	selection.Cwd = second.GetWorktreePath()
	if _, err := g.selectedTerminalDirectory(selection); err != nil {
		t.Fatal(err)
	}
	editFixtureSession(t, g, second.GetId(), func(session *clefpb.Session) {
		session.Archived = true
	})
	if _, err := g.selectedTerminalDirectory(selection); err == nil {
		t.Fatal("stale archived root usable")
	}
	req.Action = "remove"
	req.SourceId = selection.SourceKey
	callGatewayTestRPC(t, f.client, "unlink", op, req, &dirs)
	if len(dirs.GetRoots()) != 2 || dirs.GetGeneration() != 3 {
		t.Fatal("removal lost")
	}
}

func TestTerminalSourcesReplaceOnlyUntouchedPrompt(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix pty")
	}
	f := newReviewFixture(t)
	other := secondLocalCopy(t, f)
	client := startTestClefClient(t, f.client)
	sid, pid := f.thread.GetId(), f.thread.GetProjectId()
	link := &clefpb.TerminalSourcesRequest{ProjectId: pid, SessionId: sid, Action: "add", SourceId: other.GetId()}
	result := client.callRPC("add", clefpb.ClefOp_CLEF_OP_TERMINAL_SOURCES, link)
	var dirs clefpb.TerminalSourcesResponse
	if err := proto.Unmarshal(result.GetPayload(), &dirs); err != nil || len(dirs.GetRoots()) != 2 {
		t.Fatalf("source list %v %v", result.GetError(), err)
	}
	if dirs.GetRoots()[0].GetName() != "review-source" || dirs.GetRoots()[1].GetName() != "second-project" {
		t.Fatal("same-name workspaces lost folder identity")
	}
	initial := &clefpb.PtySpawnRequest{OwnerSessionId: sid, ProjectId: pid, Cwd: f.thread.GetWorktreePath(), Profile: clefpb.PtyProfile_PTY_PROFILE_SANDBOXED}
	spawn := func(key string) *clefpb.PtySessionInfo {
		t.Helper()
		response := client.callRPC(key, clefpb.ClefOp_CLEF_OP_PTY_SPAWN, initial)
		var out clefpb.PtySpawnResponse
		if err := proto.Unmarshal(response.GetPayload(), &out); err != nil || out.Session == nil {
			t.Fatalf("spawn %v %v", err, response.GetError())
		}
		return out.Session
	}
	original := spawn("first")
	initial.ReplaceSessionId = original.GetSessionId()
	initial.SourceKey = dirs.GetRoots()[1].GetKey()
	initial.Cwd = other.GetWorktreePath()
	next := spawn("update")
	client.waitPTYExit(original.GetSessionId())
	if next.GetReplacesSessionId() != original.GetSessionId() {
		t.Fatal("missing previous terminal for redocking")
	}
	if !next.GetHasInput() || next.GetOwnerSessionId() != sid || next.GetSourceKey() != initial.SourceKey || next.GetCwd() != initial.Cwd {
		t.Fatal("missing association")
	}
	verifyLinkedTerminalAccess(t, f, next.GetSessionId())
	client.sendPTYStdin(next.GetSessionId(), []byte("pwd\r"))
	client.waitPTYContains(next.GetSessionId(), initial.Cwd, 6*time.Second)
	initial.ReplaceSessionId = next.GetSessionId()
	initial.SourceKey = ""
	initial.Cwd = f.thread.GetWorktreePath()
	if res := client.callRPC("again", clefpb.ClefOp_CLEF_OP_PTY_SPAWN, initial); res.GetOk() {
		t.Fatal("replaced an interacted terminal")
	}
	if len(f.gateway.pty.ListForPairedPeer("")) != 0 {
		t.Fatal("linked terminal exposed")
	}
	client.sendPTYStdin(next.GetSessionId(), []byte("exit\r"))
	client.waitPTYExit(next.GetSessionId())
}

func verifyLinkedTerminalAccess(t *testing.T, f reviewFixture, id string) {
	t.Helper()
	g := f.gateway
	peer := f.peer
	peer.Principal.Kind = "agent"
	if peerCanReceivePTYOutput(peer, sandbox.PtyLinkedOutput) || len(g.listPTYSessionsForPeer(&peerConn{peer: peer}, "")) != 0 {
		t.Fatal("non-user principal accessed a linked terminal")
	}
	if _, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PTY_RESIZE, &clefpb.PtyResizeRequest{SessionId: id, Cols: 120, Rows: 44}); err == nil {
		t.Fatal("non-user principal resized a linked terminal")
	}
	if _, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PTY_KILL, &clefpb.PtyKillRequest{SessionId: id}); err == nil {
		t.Fatal("non-user principal closed a linked terminal")
	}
}

func TestTerminalSourcesOmitUnavailableCopies(t *testing.T) {
	f := newReviewFixture(t)
	second := secondLocalCopy(t, f)
	g := f.gateway
	linked := map[string]bool{f.thread.GetId(): true}
	editFixtureSession(t, g, second.GetId(), func(session *clefpb.Session) {
		session.SshHostId = "other"
	})
	if len(g.sourceCandidates(f.thread, linked)) != 0 {
		t.Fatal("offered a remote copy")
	}
	editFixtureSession(t, g, second.GetId(), func(session *clefpb.Session) {
		session.SshHostId = ""
	})
	if err := os.Rename(filepath.Join(second.GetWorktreePath(), ".git"), filepath.Join(second.GetWorktreePath(), "invalid")); err != nil {
		t.Fatal(err)
	}
	if len(g.sourceCandidates(f.thread, linked)) != 0 {
		t.Fatal("offered a missing baseline")
	}
}
