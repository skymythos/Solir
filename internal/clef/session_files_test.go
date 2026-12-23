package clef

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

func TestSessionWorkspaceRoutesFilesAndDiffTogether(t *testing.T) {
	g, home := newWave2BGateway(t, nil)
	repo := filepath.Join(home, "repo")
	initClefTestGitRepo(t, repo)
	g.stateMu.Lock()
	g.projectsMeta["project"] = &clefpb.Project{Id: "project", Dir: repo}
	g.sessionsMeta["main"] = &clefpb.Session{Id: "main", ProjectId: "project", WorktreeMode: "direct"}
	g.stateMu.Unlock()
	for _, id := range []string{"left", "right"} {
		dir := filepath.Join(home, id)
		if _, err := projects.RunGit(t.Context(), repo, "worktree", "add", "-b", id, dir, "HEAD"); err != nil {
			t.Fatal(err)
		}
		g.stateMu.Lock()
		g.sessionsMeta[id] = &clefpb.Session{Id: id, ProjectId: "project", WorktreeMode: "worktree", WorktreePath: dir}
		g.stateMu.Unlock()
		writeSessionFile(t, g, id, "app.go", "package "+id+"\n")
		writeSessionFile(t, g, id, id+".txt", id)
	}
	for _, id := range []string{"left", "right"} {
		checkSessionFiles(t, g, id)
		checkScopedListing(t, g, id)
		checkScopedMatches(t, g, id)
	}
	for _, id := range []string{"main", ""} {
		if !strings.Contains(readSessionFile(t, g, id), "package app") {
			t.Fatalf("project root changed via %q", id)
		}
	}
	checkSessionPathMutations(t, g)
}

func readSessionFile(t *testing.T, g *Gateway, id string) string {
	t.Helper()
	msg, err := invokePeerOp(t, g, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &clefpb.ReadFileRequest{ProjectId: "project", SessionId: id, RelPath: "app.go"})
	if err != nil {
		t.Fatal(err)
	}
	return msg.(*clefpb.ReadFileResponse).GetContent()
}

func writeSessionFile(t *testing.T, g *Gateway, id, rel, text string) {
	t.Helper()
	_, err := invokePeerOp(t, g, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE, &clefpb.WriteFileRequest{ProjectId: "project", SessionId: id, RelPath: rel, Content: text})
	if err != nil {
		t.Fatal(err)
	}
}

func checkSessionFiles(t *testing.T, g *Gateway, id string) {
	t.Helper()
	if actual := readSessionFile(t, g, id); actual != "package "+id+"\n" {
		t.Fatalf("wrong session %q content %q", id, actual)
	}
	peer := PeerContext{Transport: "unix-socket"}
	list, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES, &clefpb.ListFilesRequest{ProjectId: "project", SessionId: id})
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, file := range list.(*clefpb.ListFilesResponse).GetFiles() {
		if file.GetPath() == id+".txt" {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing file in %s", id)
	}
	diff, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &clefpb.ProjectDiffRequest{ProjectId: "project", SessionId: id})
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range diff.(*clefpb.ProjectDiffResponse).GetFiles() {
		if f.GetPath() == "app.go" && strings.Contains(f.GetPatch(), "+package "+id) {
			return
		}
	}
	t.Fatalf("wrong diff for session %q", id)
}

func checkSessionPathMutations(t *testing.T, g *Gateway) {
	t.Helper()
	peer := PeerContext{Transport: "unix-socket"}
	_, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE_DIR, &clefpb.ProjectCreateDirRequest{ProjectId: "project", SessionId: "left", RelPath: "nested"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_RENAME_PATH, &clefpb.ProjectRenamePathRequest{ProjectId: "project", SessionId: "left", OldPath: "app.go", NewPath: "nested/test.go"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_DELETE_PATH, &clefpb.ProjectDeletePathRequest{ProjectId: "project", SessionId: "left", RelPath: "nested/test.go"})
	if err != nil {
		t.Fatal(err)
	}
	if readSessionFile(t, g, "right") != "package right\n" {
		t.Fatal("sibling file changed")
	}
}

func TestSessionWorkspaceRejectsUnknownAndMismatchedTargets(t *testing.T) {
	g, root := newWave2BGateway(t, nil)
	g.stateMu.Lock()
	g.projectsMeta["p"] = &clefpb.Project{Id: "p", Dir: root}
	g.sessionsMeta["mismatch"] = &clefpb.Session{Id: "mismatch", ProjectId: "other"}
	g.sessionsMeta["missing"] = &clefpb.Session{Id: "missing", ProjectId: "p", WorktreeMode: "worktree", WorktreePath: filepath.Join(root, "missing")}
	g.sessionsMeta["remote"] = &clefpb.Session{Id: "remote", ProjectId: "p", ExecutionEnv: clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE}
	g.stateMu.Unlock()
	peer := PeerContext{Transport: "unix-socket"}
	for _, id := range []string{"unknown", "mismatch", "missing", "remote"} {
		_, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE, &clefpb.WriteFileRequest{ProjectId: "p", SessionId: id, RelPath: "wrong.txt", Content: id})
		if err == nil {
			t.Fatalf("allowed invalid write %q", id)
		}
		_, err = invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &clefpb.ProjectDiffRequest{ProjectId: "p", SessionId: id})
		if err == nil {
			t.Fatalf("allowed invalid diff %q", id)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "wrong.txt")); !os.IsNotExist(err) {
		t.Fatal("invalid target reached the project root")
	}
}

func checkScopedListing(t *testing.T, g *Gateway, id string) {
	t.Helper()
	peer := PeerContext{Transport: "unix-socket"}
	input := &clefpb.ListFilesRequest{ProjectId: "project", SessionId: id, Filter: ".TXT"}
	msg, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES, input)
	if err != nil {
		t.Fatal(err)
	}
	res := msg.(*clefpb.ListFilesResponse)
	if !res.GetScoped() || res.GetTruncated() || len(res.Files) != 1 || res.Files[0].Path != id+".txt" {
		t.Fatalf("unexpected listing for %s: %+v", id, res)
	}
	input.Filter = ""
	input.DirectChildren = true
	input.RelPath = ".git"
	if _, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES, input); err == nil {
		t.Fatal("read protected directory")
	}
}

func TestSessionReadSignalsRedactedFilesAndScopesPreview(t *testing.T) {
	g, home := newWave2BGateway(t, nil)
	repo := filepath.Join(home, "repo")
	initClefTestGitRepo(t, repo)
	g.stateMu.Lock()
	g.projectsMeta["project"] = &clefpb.Project{Id: "project", Dir: repo}
	g.sessionsMeta["main"] = &clefpb.Session{Id: "main", ProjectId: "project", WorktreeMode: "direct"}
	g.stateMu.Unlock()
	const masked = "known-private-marker"
	g.scrubber.SetSecrets([]string{masked})
	peer := PeerContext{Transport: "unix-socket"}
	read := func(content string) *clefpb.ReadFileResponse {
		t.Helper()
		if err := os.WriteFile(filepath.Join(repo, "app.go"), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		msg, err := invokePeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &clefpb.ReadFileRequest{ProjectId: "project", SessionId: "main", RelPath: "app.go"})
		if err != nil {
			t.Fatal(err)
		}
		return msg.(*clefpb.ReadFileResponse)
	}
	changed := read("package value\n" + masked)
	if !changed.Redacted || changed.Truncated || strings.Contains(changed.Content, masked) {
		t.Fatal("redacted content exposed as original")
	}
	original := read("package value\n[REDACTED]")
	if original.Redacted || original.Truncated {
		t.Fatal("literal text misidentified as a redaction")
	}
	if err := os.WriteFile(filepath.Join(repo, "draft.pdf"), []byte("%PDF-1.7\nsample"), 0o600); err != nil {
		t.Fatal(err)
	}
	in := &clefpb.ProjectDiffRequest{ProjectId: "project", SessionId: "main", Source: "working", PreviewPath: "draft.pdf"}
	op := clefpb.ClefOp_CLEF_OP_PROJECT_DIFF
	if _, err := invokePeerOp(t, g, PeerContext{Transport: "paired"}, op, in); err == nil {
		t.Fatal("remote preview")
	}
	msg, err := invokePeerOp(t, g, peer, op, in)
	if err != nil {
		t.Fatal(err)
	}
	preview := msg.(*clefpb.ProjectDiffResponse).GetPreview()
	if preview.GetPath() != in.PreviewPath || len(preview.GetAfter()) == 0 {
		t.Fatal("missing document")
	}
	in.ProjectId = "other"
	if _, err = invokePeerOp(t, g, peer, op, in); err == nil {
		t.Fatal("cross-project media")
	}
}

func checkScopedMatches(t *testing.T, g *Gateway, id string) {
	t.Helper()
	peer := PeerContext{Transport: "unix-socket"}
	op := clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES
	input := &clefpb.ListFilesRequest{ProjectId: "project", SessionId: id, ContentQuery: &clefpb.FileContentQuery{Query: "package", FileMask: "*.go"}}
	request := func() *clefpb.FileContentResults {
		t.Helper()
		msg, err := invokePeerOp(t, g, peer, op, input)
		if err != nil {
			t.Fatal(err)
		}
		result := msg.(*clefpb.ListFilesResponse)
		if !result.Scoped || result.ContentResults == nil || len(result.Files) != 0 {
			t.Fatal("wrong response format")
		}
		return result.ContentResults
	}
	if found := request(); len(found.Matches) != 1 || found.Matches[0].After != " "+id || found.Matches[0].Line != 1 {
		t.Fatalf("wrong workspace %v", found)
	}
	if _, err := invokePeerOp(t, g, PeerContext{Transport: "paired"}, op, input); err == nil {
		t.Fatal("remote bulk search allowed")
	}
	input.Filter = "app"
	if _, err := invokePeerOp(t, g, peer, op, input); err == nil {
		t.Fatal("ambiguous file query")
	}
	input.Filter = ""
	input.ProjectId = "unrelated"
	if _, err := invokePeerOp(t, g, peer, op, input); err == nil {
		t.Fatal("mixed session search")
	}
	input.ProjectId = "project"
	const secret = "private-needle-123"
	g.scrubber.SetSecrets([]string{secret})
	defer g.scrubber.SetSecrets(nil)
	writeSessionFile(t, g, id, "secret.go", "Marker "+secret+"\n")
	input.ContentQuery.Query = "needle"
	if len(request().Matches) != 0 {
		t.Fatal("search matched inside a redaction")
	}
	input.ContentQuery.Query = "marker"
	if got := request(); len(got.Matches) != 1 || got.Matches[0].After != " [REDACTED]" {
		t.Fatal("unredacted snippet")
	}
}
