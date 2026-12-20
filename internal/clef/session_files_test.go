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
