package clef

import (
	"os"
	"path/filepath"
	"testing"

	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestLinkedRootScopedReads(t *testing.T) {
	f := newReviewFixture(t)
	other := secondLocalCopy(t, f)
	pid, sid := f.thread.GetProjectId(), f.thread.GetId()
	if err := os.WriteFile(filepath.Join(other.GetWorktreePath(), "README.md"), []byte("second\n"), 0600); err != nil {
		t.Fatal(err)
	}
	var roots pb.TerminalSourcesResponse
	link := &pb.TerminalSourcesRequest{ProjectId: pid, SessionId: sid, Action: "add", SourceId: other.GetId()}
	callGatewayTestRPC(t, f.client, "link", pb.ClefOp_CLEF_OP_TERMINAL_SOURCES, link, &roots)
	key := roots.Roots[1].Key
	req := &pb.ReadFileRequest{ProjectId: pid, SessionId: sid, RootKey: key, RelPath: "README.md"}
	var file pb.ReadFileResponse
	callGatewayTestRPC(t, f.client, "open", pb.ClefOp_CLEF_OP_PROJECT_READ_FILE, req, &file)
	if file.Content != "second\n" || file.RootKey != key {
		t.Fatal("file outside selected root")
	}
	var tree pb.ListFilesResponse
	callGatewayTestRPC(t, f.client, "ls", pb.ClefOp_CLEF_OP_PROJECT_LIST_FILES, &pb.ListFilesRequest{ProjectId: pid, SessionId: sid, RootKey: key, DirectChildren: true}, &tree)
	if tree.RootKey != key {
		t.Fatal("lost directory identity")
	}
	checkLinkedReview(t, f, key)
	peer := f.peer
	peer.Transport = "iroh-p2p"
	if _, err := invokePeerOp(t, f.gateway, peer, pb.ClefOp_CLEF_OP_PROJECT_READ_FILE, req); err == nil {
		t.Fatal("paired access to linked copy")
	}
	link.Action, link.SourceId = "remove", key
	callGatewayTestRPC(t, f.client, "unlink", pb.ClefOp_CLEF_OP_TERMINAL_SOURCES, link, &roots)
	if _, err := invokePeerOp(t, f.gateway, f.peer, pb.ClefOp_CLEF_OP_PROJECT_READ_FILE, req); err == nil {
		t.Fatal("removed root still readable")
	}
}

func checkLinkedReview(t *testing.T, f reviewFixture, key string) {
	t.Helper()
	pid, sid := f.thread.GetProjectId(), f.thread.GetId()
	diff := &pb.ProjectDiffRequest{ProjectId: pid, SessionId: sid, RootKey: key, Source: "working"}
	var changes pb.ProjectDiffResponse
	callGatewayTestRPC(t, f.client, "changes", pb.ClefOp_CLEF_OP_PROJECT_DIFF, diff, &changes)
	if changes.RootKey != key || len(changes.Files) != 1 || changes.ReviewRevision != "" || changes.ReviewStatus != nil {
		t.Fatal("invalid linked review")
	}
	var history pb.GitLogAndSyncResponse
	log := &pb.GitLogAndSyncRequest{ProjectId: pid, SessionId: sid, RootKey: key, Action: "log", Limit: 10}
	callGatewayTestRPC(t, f.client, "history", pb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC, log, &history)
	if history.RootKey != key || len(history.Commits) == 0 {
		t.Fatal("lost history")
	}
	diff.Source, diff.CommitSha = "commit", history.Commits[0].Sha
	callGatewayTestRPC(t, f.client, "commit", pb.ClefOp_CLEF_OP_PROJECT_DIFF, diff, &changes)
	if changes.RootKey != key || changes.CommitSha != diff.CommitSha || len(changes.Files) != 1 || changes.ReviewRevision != "" {
		t.Fatal("invalid commit review")
	}
	diff.SnapshotPath = "README.md"
	callGatewayTestRPC(t, f.client, "snapshot", pb.ClefOp_CLEF_OP_PROJECT_DIFF, diff, &changes)
	if changes.GetSnapshot().GetContent() != "hello\n" {
		t.Fatal("read working copy for commit snapshot")
	}
	var branches pb.GitBranchesResponse
	request := &pb.GitBranchesRequest{ProjectId: pid, SessionId: sid, RootKey: key, Action: "list"}
	callGatewayTestRPC(t, f.client, "branches", pb.ClefOp_CLEF_OP_GIT_BRANCHES, request, &branches)
	if branches.RootKey != key || len(branches.Branches) == 0 {
		t.Fatal("lost branch identity")
	}
	request.Action = "checkout"
	if _, err := invokePeerOp(t, f.gateway, f.peer, pb.ClefOp_CLEF_OP_GIT_BRANCHES, request); err == nil {
		t.Fatal("linked checkout enabled")
	}
	log.Action = "push"
	if _, err := invokePeerOp(t, f.gateway, f.peer, pb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC, log); err == nil {
		t.Fatal("linked writes enabled")
	}
}
