package clef

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/navigation"
)

const navSettingsOp = clefpb.ClefOp_CLEF_OP_NAVIGATION_SETTINGS
const navQueryOp = clefpb.ClefOp_CLEF_OP_CODE_NAVIGATION

func testNavigationSettings(t *testing.T, f reviewFixture, in *clefpb.NavigationSettingsRequest) *clefpb.NavigationSettingsResponse {
	t.Helper()
	var reply clefpb.NavigationSettingsResponse
	callGatewayTestRPC(t, f.client, "navigation-settings", navSettingsOp, in, &reply)
	return &reply
}

func testRegisteredServer(t *testing.T, reply *clefpb.NavigationSettingsResponse) *clefpb.LanguageServer {
	t.Helper()
	servers := reply.GetServers()
	if len(servers) == 0 || servers[0] == nil {
		t.Fatal("registration returned no language server")
	}
	return servers[0]
}

func testNavQuery(t *testing.T, f reviewFixture, in *navRequest, status string) *navResponse {
	t.Helper()
	var reply navResponse
	callGatewayTestRPC(t, f.client, "navigation-query", navQueryOp, in, &reply)
	if reply.GetStatus() != status {
		t.Fatalf("expected %s: %+v", status, &reply)
	}
	return &reply
}

func testToolFile(t *testing.T, f reviewFixture, path, content string) string {
	t.Helper()
	if err := os.WriteFile(filepath.Join(f.thread.GetWorktreePath(), path), []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	read := &clefpb.ReadFileRequest{ProjectId: f.thread.GetProjectId(), SessionId: f.thread.GetId(), RelPath: path}
	var reply clefpb.ReadFileResponse
	callGatewayTestRPC(t, f.client, "read-tool-file", clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, read, &reply)
	if reply.GetRevision() == "" || reply.GetContent() != content {
		t.Fatalf("failed to load tool file %s", path)
	}
	return reply.GetRevision()
}

func TestCodeNavigationSettingsAreOfflineAndLocal(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	session, project := f.thread.GetId(), f.thread.GetProjectId()
	in := &navRequest{ProjectId: project, SessionId: session, Path: "file.go", Action: "definition", RequestId: "req"}
	testNavQuery(t, f, in, "missing")
	remote := f.peer
	remote.Transport = "iroh-p2p"
	for _, op := range []clefpb.ClefOp{navSettingsOp, navQueryOp} {
		if threadOperationEnabled(remote, op) {
			t.Fatal("remote navigation enabled")
		}
	}
	for _, path := range []string{"/bin/sh", "https://example.test/gopls", "gopls", filepath.Join(f.repo, "gopls")} {
		req := &clefpb.NavigationSettingsRequest{Action: "register", Language: "go", Path: path}
		if _, err := invokePeerOp(t, g, f.peer, navSettingsOp, req); err == nil {
			t.Fatalf("registered %s", path)
		}
	}
	testNavigationSettings(t, f, &clefpb.NavigationSettingsRequest{Action: "project", ProjectId: project})
	testNavQuery(t, f, in, "paused")
	testNavigationSettings(t, f, &clefpb.NavigationSettingsRequest{Action: "project", ProjectId: project, Enabled: true})
	testNavQuery(t, f, in, "missing")
	path := filepath.Join(t.TempDir(), "gopls")
	if err := os.WriteFile(path, []byte("registered"), 0700); err != nil {
		t.Fatal(err)
	}
	registered := testNavigationSettings(t, f, &clefpb.NavigationSettingsRequest{Action: "register", Language: "go", Path: path})
	server := testRegisteredServer(t, registered)
	if server.GetActive() || !server.GetAvailable() {
		t.Fatal("unexpected launch or missing service")
	}
	in.Revision = testToolFile(t, f, in.Path, "package example\n")
	if err := os.WriteFile(path, []byte("replaced"), 0700); err != nil {
		t.Fatal(err)
	}
	testNavQuery(t, f, in, "unavailable")
	testNavigationSettings(t, f, &clefpb.NavigationSettingsRequest{Action: "remove", Language: "go", ServerKey: server.GetKey()})
	if _, err := os.Stat(path); err != nil {
		t.Fatal("unregister deleted a file")
	}
	in.SessionId = g.projectSnapshot(project).GetMainSessionId()
	testNavQuery(t, f, in, "workspace")
}

func TestCodeNavigationRealDraftAndPause(t *testing.T) {
	path := os.Getenv("SOLIR_TEST_CLANGD")
	if path == "" {
		return
	}
	f := newReviewFixture(t)
	req := &clefpb.NavigationSettingsRequest{Action: "register", Language: "cpp", Path: path}
	server := testRegisteredServer(t, testNavigationSettings(t, f, req))
	const disk = "int unrelated = 1;\n"
	draft := "int target() { return 7; }\nint resolved = target();\n"
	in := &navRequest{Action: "definition", RequestId: "active", ProjectId: f.thread.GetProjectId(), SessionId: f.thread.GetId(), Path: "edit.cpp", Line: 1, Character: 17, Draft: &draft, Revision: "expired"}
	testNavQuery(t, f, in, "stale")
	in.Revision = testToolFile(t, f, in.Path, disk)
	result := testNavQuery(t, f, in, "ready")
	if len(result.GetLocations()) != 1 || result.GetLocations()[0].GetLine() != 0 || !result.GetServer().GetActive() {
		t.Fatalf("unexpected result: %v", result)
	}
	if data, err := os.ReadFile(filepath.Join(f.thread.GetWorktreePath(), in.Path)); err != nil || string(data) != disk {
		t.Fatal("draft changed the file")
	}
	req.Action = "remove"
	req.ServerKey = server.GetKey()
	if _, err := invokePeerOp(t, f.gateway, f.peer, navSettingsOp, req); !errors.Is(err, errServerActive) {
		t.Fatalf("removed active server: %v", err)
	}
	testNavigationSettings(t, f, &clefpb.NavigationSettingsRequest{Action: "language", Language: "cpp"})
	testNavQuery(t, f, in, "paused")
	if len(testNavigationSettings(t, f, req).GetServers()) != 0 {
		t.Fatal("failed to unregister")
	}
}

func TestCodeNavigationGuardsEveryRootAndAlias(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	auxiliary := t.TempDir()
	g.stateMu.Lock()
	p := g.projectsMeta[f.thread.GetProjectId()]
	if p == nil {
		g.stateMu.Unlock()
		t.Fatalf("missing fixture project %q", f.thread.GetProjectId())
	}
	p.Dirs = append(p.Dirs, auxiliary)
	g.stateMu.Unlock()
	outside := filepath.Join(t.TempDir(), "gopls")
	inside := filepath.Join(auxiliary, "gopls")
	for _, path := range []string{inside, outside} {
		if err := os.WriteFile(path, []byte("test"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	localAlias := filepath.Join(f.repo, "gopls")
	externalAlias := filepath.Join(t.TempDir(), "gopls")
	if err := os.Symlink(outside, localAlias); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(inside, externalAlias); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{inside, localAlias, externalAlias} {
		req := &clefpb.NavigationSettingsRequest{Action: "register", Language: "go", Path: path}
		if _, err := invokePeerOp(t, g, f.peer, navSettingsOp, req); !errors.Is(err, navigation.ErrUnavailable) {
			t.Fatalf("accepted project executable: %s (%v)", path, err)
		}
	}
}

func TestCodeNavigationCancellationBeforeJobAdmission(t *testing.T) {
	f := newReviewFixture(t)
	in := &navRequest{ProjectId: f.thread.GetProjectId(), SessionId: f.thread.GetId(), Path: "file.go", RequestId: "queued", Action: "cancel"}
	testNavQuery(t, f, in, "cancelled")
	in.Action = "definition"
	other, err := invokePeerOp(t, f.gateway, f.peer, navQueryOp, in)
	if err != nil || other.(*navResponse).GetStatus() != "missing" {
		t.Fatal("cancellation crossed peer boundary")
	}
	testNavQuery(t, f, in, "cancelled")
	in.RequestId = "other"
	testNavQuery(t, f, in, "missing")
}
