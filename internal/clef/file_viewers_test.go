package clef

import (
	"os"
	"path/filepath"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const viewerOp = clefpb.ClefOp_CLEF_OP_FILE_VIEWER

func testViewer(t *testing.T, f reviewFixture, in *viewerRequest, status string) *viewerResponse {
	t.Helper()
	var reply viewerResponse
	callGatewayTestRPC(t, f.client, "viewer-"+in.GetAction(), viewerOp, in, &reply)
	if reply.GetStatus() != status {
		t.Fatalf("expected %s: %+v", status, &reply)
	}
	if status != "ready" && reply.GetContent() != "" {
		t.Fatalf("unexpected content for %s", status)
	}
	return &reply
}

func newViewerTest(t *testing.T) (reviewFixture, *viewerRequest) {
	t.Helper()
	f := newReviewFixture(t)
	reg := f.gateway.pluginsReg
	entry := findPluginEntryByID(reg.List(), "solir.data-explorer")
	active, err := reg.Install(&clefpb.PluginInstallRequest{PluginId: entry.GetId(), ConsentFingerprint: entry.GetPermissionFingerprint()})
	if err != nil {
		t.Fatal(err)
	}
	viewers := active.GetViewers()
	if len(viewers) == 0 || viewers[0].GetKey() == "" {
		t.Fatal("data explorer installed without a viewer key")
	}
	in := &viewerRequest{ProjectId: f.thread.GetProjectId(), SessionId: f.thread.GetId(), Path: "data.json", Action: "inspect", Handler: viewers[0].GetKey()}
	in.Revision = testToolFile(t, f, in.Path, "[123]")
	return f, in
}

func TestFileViewerConsentIsSpecific(t *testing.T) {
	f, in := newViewerTest(t)
	remote := f.peer
	remote.Transport = "iroh-p2p"
	if _, err := invokePeerOp(t, f.gateway, remote, viewerOp, in); err == nil || threadOperationEnabled(remote, viewerOp) {
		t.Fatal("remote viewer allowed")
	}
	grant := testViewer(t, f, in, "ask")
	in.Action, in.Receipt, in.Grant = "open", grant.GetReceipt(), "always"
	reply, err := invokePeerOp(t, f.gateway, f.peer, viewerOp, in)
	if err != nil || reply.(*viewerResponse).GetStatus() != "stale" {
		t.Fatal("other connection consumed receipt")
	}
	in.Path = "other.json"
	in.Revision = testToolFile(t, f, in.Path, "[123]")
	testViewer(t, f, in, "stale")
	in.Path = "data.json"
	in.Revision = testToolFile(t, f, in.Path, "[456]")
	testViewer(t, f, in, "stale")
	in.Action = "inspect"
	grant = testViewer(t, f, in, "ask")
	in.Action = "builtin"
	testViewer(t, f, in, "builtin")
	in.Action, in.Receipt = "open", grant.GetReceipt()
	testViewer(t, f, in, "stale")
	in.Action = "inspect"
	grant = testViewer(t, f, in, "ask")
	if _, err := f.gateway.pluginsReg.Toggle("solir.data-explorer", false); err != nil {
		t.Fatal(err)
	}
	in.Action, in.Receipt = "open", grant.GetReceipt()
	testViewer(t, f, in, "unavailable")
	in.SessionId = ""
	if _, err := invokePeerOp(t, f.gateway, f.peer, viewerOp, in); err == nil {
		t.Fatal("main project allowed")
	}
}

func TestFileViewerPreferenceAfterAcceptedResult(t *testing.T) {
	f, in := newViewerTest(t)
	handler := in.GetHandler()
	in.Handler = ""
	grant := testViewer(t, f, in, "ask")
	if grant.GetHandler() != handler || grant.GetPreference() != "" {
		t.Fatal("first suggestion must ask without saving a preference")
	}
	in.Handler = handler
	in.Action, in.Receipt, in.Grant = "open", grant.GetReceipt(), "once"
	var result viewerResponse
	callGatewayTestRPC(t, f.client, "viewer-open", viewerOp, in, &result)
	if result.GetStatus() == "unavailable" {
		t.Skip("offline isolation unavailable")
	}
	if result.GetStatus() != "ready" || result.GetContent() != "[123]" || result.GetFormat() != "json" || result.GetReceipt() != "" {
		t.Fatalf("invalid result: %+v", &result)
	}
	testViewer(t, f, in, "stale")
	in.Action, in.Handler = "inspect", ""
	if testViewer(t, f, in, "ask").GetPreference() != "" {
		t.Fatal("saved preference before the viewer appeared")
	}
	in.Action = "builtin"
	testViewer(t, f, in, "builtin")
	in.Action, in.Handler = "inspect", handler
	grant = testViewer(t, f, in, "ask")
	in.Action, in.Receipt = "open", grant.GetReceipt()
	if testViewer(t, f, in, "ready").GetReceipt() != "" {
		t.Fatal("single-file permission can change preferences")
	}
	in.Action, in.Handler = "inspect", ""
	testViewer(t, f, in, "builtin")
	in.Handler = handler
	grant = testViewer(t, f, in, "ask")
	in.Action, in.Handler, in.Receipt, in.Grant = "open", handler, grant.GetReceipt(), "always"
	in.Receipt = testViewer(t, f, in, "ready").GetReceipt()
	receipt := in.GetReceipt()
	in.Action, in.Handler = "inspect", ""
	testViewer(t, f, in, "builtin")
	in.Action, in.Handler, in.Receipt = "commit", handler, receipt
	testViewer(t, f, in, "committed")
	testViewer(t, f, in, "stale")
	in.Action, in.Handler, in.Receipt = "inspect", "", ""
	in.Path = "another.JSON"
	in.Revision = testToolFile(t, f, in.Path, "[321]")
	auto := testViewer(t, f, in, "ready")
	if auto.GetContent() != "[321]" || auto.GetReceipt() != "" {
		t.Fatal("wrong automatic rendering")
	}
	in.Action = "builtin"
	testViewer(t, f, in, "builtin")
	in.Action = "inspect"
	testViewer(t, f, in, "builtin")
}

func TestFileViewerConsentRequiresTheSameBytes(t *testing.T) {
	f, in := newViewerTest(t)
	ticket := testViewer(t, f, in, "ask")
	path := filepath.Join(f.thread.GetWorktreePath(), in.Path)
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, in.Path, "[321]")
	if err := os.Chtimes(path, before.ModTime(), before.ModTime()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.gateway.toolDocument(t.Context(), f.thread, in.Path, in.Revision); err != nil {
		t.Fatalf("same revision expected for test: %v", err)
	}
	in.Action, in.Receipt, in.Grant = "open", ticket.GetReceipt(), "once"
	testViewer(t, f, in, "stale")
	in.Path = "example.png"
	const content = "\x89PNG\r\n\x1a\n\x00\x00\xffsample-token"
	f.write(t, in.Path, content)
	var response clefpb.ReadFileResponse
	callGatewayTestRPC(t, f.client, "test-image", clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &clefpb.ReadFileRequest{ProjectId: in.ProjectId, SessionId: in.SessionId, RelPath: in.Path}, &response)
	in.Revision = response.GetRevision()
	if !response.GetIsBinary() || in.GetRevision() == "" {
		t.Fatal("missing image")
	}
	data, err := f.gateway.viewerData(t.Context(), f.thread, in)
	if err != nil || string(data) != content {
		t.Fatal("binary changed")
	}
	f.gateway.scrubber.SetSecrets([]string{"sample-token"})
	if _, err := f.gateway.viewerData(t.Context(), f.thread, in); err == nil {
		t.Fatal("binary contains redacted bytes")
	}
}
