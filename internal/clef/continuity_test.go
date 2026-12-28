package clef

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func (f reviewFixture) conversationTurn(t *testing.T, prompt string) *clefpb.SendPromptResponse {
	t.Helper()
	result, err := f.gateway.sendSessionPrompt(t.Context(), nil, &clefpb.SendPromptRequest{SessionId: f.thread.Id, ToolId: "codex", WorkspaceMode: "read", Prompt: prompt}, prompt)
	if err != nil {
		t.Fatal(err)
	}
	f.gateway.asyncWG.Wait()
	if end := f.gateway.runSnapshot(f.thread.Id); end.GetStatus() != "done" {
		t.Fatalf("incomplete run %v", end)
	}
	return result
}

func (f reviewFixture) branch(t *testing.T, mode string, anchor sessionlog.EventEnvelope) *clefpb.Session {
	t.Helper()
	req := &clefpb.ForkSessionRequest{SessionId: f.thread.Id, UpToSeq: anchor.Seq, ExpectedEpoch: anchor.Epoch, AnchorBlockId: anchor.BlockID, WorktreeMode: mode}
	send := func() *clefpb.Session {
		result := callKeyedRPC(t, f.client, "fork-"+mode, mode, clefpb.ClefOp_CLEF_OP_SESSION_FORK, req)
		if !result.Ok {
			t.Fatalf("fork: %v", result.Error)
		}
		var child clefpb.Session
		if err := proto.Unmarshal(result.Payload, &child); err != nil {
			t.Fatal(err)
		}
		return &child
	}
	child := send()
	if child.Id != send().Id || child.ParentSessionId != f.thread.Id {
		t.Fatal("duplicate or unrelated branch")
	}
	return child
}

func TestBranchContextAndIsolation(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	g.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "response to " + in.Prompt}, nil
	}
	f.conversationTurn(t, "earlier")
	f.conversationTurn(t, "later")
	history, err := g.cfg.Sessions.Replay(f.thread.Id, 0)
	if err != nil || len(history) != 4 {
		t.Fatalf("history: %v %v", history, err)
	}
	side := f.branch(t, "side_chat", history[1])
	if !side.SideChat || side.EventCount != 0 {
		t.Fatalf("side chat copied visible parent rows: %+v", side)
	}
	if _, err := g.sendSessionPrompt(t.Context(), nil, &clefpb.SendPromptRequest{SessionId: side.Id, ToolId: "codex", WorkspaceMode: "read", Prompt: "ask"}, "child"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	contextText := g.buildRecentSessionHistoryContext(side.Id, "", "codex")
	if !strings.Contains(contextText, "earlier") || strings.Contains(contextText, "later") || !strings.Contains(contextText, "ask") {
		t.Fatalf("wrong context: %s", contextText)
	}
	linked := f.branch(t, "linked", history[0])
	if linked.EventCount != 2 || linked.WorktreePath != "" {
		t.Fatalf("wrong boundary %v", linked)
	}
	if dir, err := g.resolveSessionDir(linked.ProjectId, linked.Id); err != nil || dir != f.thread.WorktreePath {
		t.Fatalf("same directory: %s %v", dir, err)
	}
	if _, err := g.resolveWritableSessionDir(linked.ProjectId, linked.Id); err == nil {
		t.Fatal("linked copy was writable")
	}
	f.write(t, "README.md", "local change")
	fork := f.branch(t, "new_worktree", history[1])
	dir, err := g.resolveWritableSessionDir(fork.ProjectId, fork.Id)
	if err != nil || dir == f.thread.WorktreePath || dir == f.repo {
		t.Fatalf("copy: %s %v", dir, err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "README.md"))
	if err != nil || string(data) != "local change" {
		t.Fatalf("copied wrong version: %s %v", data, err)
	}
}

func TestSideChatTransfersQueuedMessageOnce(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	g.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: in.Prompt}, nil
	}
	f.conversationTurn(t, "main")
	sid := f.thread.Id
	digest, uri, err := g.cfg.Sessions.StoreAttachment(sid, []byte("note"))
	if err != nil {
		t.Fatal(err)
	}
	msgs, err := g.orch.MutateQueue(&clefpb.SessionQueueUpsertRequest{SessionId: sid, Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE, ItemId: "question", Prompt: "go deeper", Attachments: []string{uri, uri}, AttachmentNames: []string{"note.txt", "copy.txt"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 1 || msgs[0] == nil || msgs[0].Id != "question" {
		t.Fatalf("expected one queued question, got %v", msgs)
	}
	fork := &clefpb.ForkSessionRequest{SessionId: sid, WorktreeMode: "side_chat", QueueItemId: msgs[0].Id, QueuePrompt: "old"}
	if callKeyedRPC(t, f.client, "fork-stale", "stale", clefpb.ClefOp_CLEF_OP_SESSION_FORK, fork).Ok || len(g.orch.ListQueue(sid)) != 1 {
		t.Fatal("stale move changed the queue")
	}
	fork.QueuePrompt = msgs[0].Prompt
	result := callKeyedRPC(t, f.client, "fork-side", "side", clefpb.ClefOp_CLEF_OP_SESSION_FORK, fork)
	var child clefpb.Session
	if !result.Ok || proto.Unmarshal(result.Payload, &child) != nil {
		t.Fatalf("side chat: %v", result.Error)
	}
	if len(g.orch.ListQueue(sid)) != 0 || len(g.orch.ListQueue(child.Id)) != 1 {
		t.Fatal("did not move queued message")
	}
	steer := &clefpb.SessionSteerRequest{SessionId: child.Id, QueueItemId: fork.QueueItemId, Prompt: fork.QueuePrompt}
	if reply := callKeyedRPC(t, f.client, "deliver", "queue", clefpb.ClefOp_CLEF_OP_SESSION_STEER, steer); !reply.Ok {
		t.Fatalf("deliver: %v", reply.Error)
	}
	g.asyncWG.Wait()
	events, err := g.cfg.Sessions.Replay(child.Id, 0)
	if err != nil || len(events) < 2 {
		t.Fatalf("missing child transcript: %v", err)
	}
	meta := envelopeToStreamBlock(events[0], "codex").Meta
	want := "solir://attachments/" + child.Id + "/" + digest
	if strings.Join(meta.GetAttachments(), ",") != want+","+want || strings.Join(meta.GetAttachmentNames(), ",") != "note.txt,copy.txt" {
		t.Fatalf("lost attachment identities: %v", meta)
	}
	if callKeyedRPC(t, f.client, "again", "late", clefpb.ClefOp_CLEF_OP_SESSION_STEER, steer).Ok || len(g.orch.ListQueue(child.Id)) != 0 {
		t.Fatal("replayed a delivered message")
	}
}

func TestRevisePromptOnceWithoutWorkspaceReset(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	calls := 0
	g.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		calls++
		return parsedCLIOutput{Text: "reply " + in.Prompt}, nil
	}
	first := f.conversationTurn(t, "original")
	before := requireSessionSnapshot(t, g, f.thread.Id)
	f.conversationTurn(t, "follow up")
	f.write(t, "README.md", "do not reset")
	req := &clefpb.SendPromptRequest{SessionId: f.thread.Id, ToolId: "codex", WorkspaceMode: "read", Prompt: "revised", ReplaceEventSeq: first.UserEventSeq, ReplaceBlockId: "blk-u-" + first.RunId, ExpectedRevision: before.Revision}
	stale := callKeyedRPC(t, f.client, "old", "edit", clefpb.ClefOp_CLEF_OP_SESSION_REVISE, req)
	if stale.Ok || stale.Error.GetReason() != "HISTORY_CHANGED" {
		t.Fatalf("stale revision accepted: %v", stale)
	}
	req.ExpectedRevision = requireSessionSnapshot(t, g, f.thread.Id).Revision
	if callKeyedRPC(t, f.client, "wrong-op", "edit", clefpb.ClefOp_CLEF_OP_SESSION_SEND, req).Ok {
		t.Fatal("edit accepted on send")
	}
	for _, id := range []string{"one", "retry"} {
		edited := callKeyedRPC(t, f.client, id, "edit", clefpb.ClefOp_CLEF_OP_SESSION_REVISE, req)
		if !edited.Ok {
			t.Fatalf("revise: %v", edited.Error)
		}
		g.asyncWG.Wait()
	}
	after := requireSessionSnapshot(t, g, f.thread.Id)
	if after.Epoch != before.Epoch+1 || after.EventCount != 2 || calls != 3 {
		t.Fatalf("history after edit: %v calls=%d", after, calls)
	}
	if _, ok := g.turnCheckpoint(f.thread.Id, first.RunId); ok {
		t.Fatal("removed checkpoint remained accessible")
	}
	data, err := os.ReadFile(filepath.Join(f.thread.WorktreePath, "README.md"))
	if err != nil || string(data) != "do not reset" {
		t.Fatalf("edited workspace: %v %s", err, data)
	}
}

func TestTurnSnapshotPinnedToPriorRun(t *testing.T) {
	f := newReviewFixture(t)
	f.write(t, "README.md", "initial\n")
	f.gateway.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "edited"}, os.WriteFile(filepath.Join(f.thread.WorktreePath, "README.md"), []byte(in.Prompt+"\n"), 0600)
	}
	a := f.conversationTurn(t, "middle")
	b := f.conversationTurn(t, "newest")
	f.write(t, "README.md", "live\n")
	req := &clefpb.ProjectDiffRequest{SessionId: f.thread.Id, ProjectId: f.thread.ProjectId, Source: "last-turn"}
	read := func() *clefpb.ProjectDiffResponse {
		var out clefpb.ProjectDiffResponse
		callGatewayTestRPC(t, f.client, "history", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req, &out)
		return &out
	}
	latest := read()
	if latest.TurnId != b.RunId || latest.ReviewRevision != "" || len(latest.Files) != 1 || !strings.Contains(latest.Files[0].Patch, "+newest") {
		t.Fatalf("wrong last turn: %v", latest)
	}
	req.Source, req.TurnId, req.ContextPath, req.FullContext = "turn", a.RunId, "README.md", true
	old := read()
	if len(old.Files) != 1 || !strings.Contains(old.Files[0].Patch, "-initial") || strings.Contains(old.Files[0].Patch, "newest") {
		t.Fatalf("old patch: %v", old)
	}
	req.ContextPath, req.FullContext, req.SnapshotPath = "", false, "README.md"
	if read().Snapshot.GetContent() != "middle\n" {
		t.Fatal("snapshot followed live file")
	}
	req.BeforeSnapshot = true
	if read().Snapshot.GetContent() != "initial\n" {
		t.Fatal("wrong base")
	}
	for _, path := range []string{".git/config", "../README.md", ".env", "missing"} {
		req.SnapshotPath = path
		if callPipeRPC(t, f.client, "forbidden", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req).Ok {
			t.Errorf("snapshot leaked %s", path)
		}
	}
	req.SnapshotPath, req.TurnId = "README.md", "missing"
	if callPipeRPC(t, f.client, "gone", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req).Ok {
		t.Fatal("fell back to live")
	}
}

func TestNativeBindingScopeAndEpoch(t *testing.T) {
	native := &sessionlog.NativeThread{ThreadID: "n", TurnID: "t", Scope: "workspace", Account: "actor"}
	prior := sessionlog.RunFact{ID: "run", Native: native, Epoch: 1, Status: "done"}
	h := sessionlog.ThreadHistory{Previous: prior, Successful: prior, Latest: sessionlog.RunFact{Epoch: 1}}
	if ref := continuationFor(h, "workspace", false); ref.Fork || ref.ThreadID != "n" {
		t.Fatalf("did not resume: %+v", ref)
	}
	if ref := continuationFor(h, "other", false); ref.ThreadID != "" || ref.Account != "actor" {
		t.Fatalf("reused another project: %+v", ref)
	}
	h.Previous.Restored = true
	if ref := continuationFor(h, "workspace", false); !ref.Fork || ref.TurnID != "t" {
		t.Fatalf("restored response resumed in place: %+v", ref)
	}
	h.Previous.Restored = false
	h.Latest.Epoch = 2
	if ref := continuationFor(h, "workspace", false); !ref.Fork || ref.TurnID != "t" {
		t.Fatalf("edited in place: %+v", ref)
	}
	if ref := continuationFor(h, "workspace", true); ref.Account != "" || ref.ThreadID != "" {
		t.Fatal("retained previous account after handoff")
	}
}

func TestBranchReviewOnlyIncludesInheritedTurns(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	f.write(t, "README.md", "initial\n")
	g.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "edited"}, os.WriteFile(filepath.Join(f.thread.WorktreePath, "README.md"), []byte(in.Prompt+"\n"), 0600)
	}
	a := f.conversationTurn(t, "before the fork")
	b := f.conversationTurn(t, "later")
	history, err := g.cfg.Sessions.Replay(f.thread.Id, 0)
	if err != nil || len(history) != 4 {
		t.Fatalf("history: %v %v", history, err)
	}
	req := &clefpb.ProjectDiffRequest{ProjectId: f.thread.ProjectId, Source: "last-turn", SnapshotPath: "README.md"}
	for _, mode := range []string{"linked", "new_worktree", "side_chat"} {
		child := f.branch(t, mode, history[0])
		req.SessionId = child.Id
		req.Source, req.TurnId = "turn", b.RunId
		if callPipeRPC(t, f.client, "late", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req).Ok {
			t.Fatal("later version available from fork")
		}
		if child.SideChat {
			req.TurnId = a.RunId
			if callPipeRPC(t, f.client, "side", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req).Ok {
				t.Fatal("context alone allowed snapshot access")
			}
			continue
		}
		req.Source, req.TurnId = "last-turn", ""
		var out clefpb.ProjectDiffResponse
		callGatewayTestRPC(t, f.client, "snapshot", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req, &out)
		if out.GetSnapshot().GetContent() != "before the fork\n" || out.TurnId != a.RunId || out.ReviewRevision != "" {
			t.Fatalf("wrong inherited version: %v", &out)
		}
		events, err := g.cfg.Sessions.Replay(child.Id, 0)
		if err != nil || len(events) != 2 {
			t.Fatalf("child events: %v %v", events, err)
		}
		var page clefpb.LoadSessionBlocksResponse
		callGatewayTestRPC(t, f.client, "page", clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{SessionId: child.Id, Limit: 1}, &page)
		if len(page.Blocks) != 1 || page.Blocks[0].GetMeta().GetSourceSessionId() != f.thread.Id {
			t.Fatalf("missing original workspace: %v", page.Blocks)
		}
		next := f
		next.thread = child
		nested := next.branch(t, "linked", events[0])
		if nested.EventCount != 2 {
			t.Fatalf("nested fork missed the reply: %v", nested)
		}
		req.SessionId, req.Source, req.TurnId = nested.Id, "turn", a.RunId
		callGatewayTestRPC(t, f.client, "nested", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, req, &out)
		if out.GetSnapshot().GetContent() != "before the fork\n" {
			t.Fatal("nested copy lost original version")
		}
	}
}

func recordColdTurn(t *testing.T, g *Gateway, req *clefpb.SendPromptRequest) *adapters.ThreadReference {
	t.Helper()
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	var actual *adapters.ThreadReference
	g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		id := g.runSnapshot(in.SessionId).RunId
		work, readOnly, err := g.turnDirectory(layout, in)
		if err != nil {
			return parsedCLIOutput{}, err
		}
		turn := adapters.TurnRequest{SessionID: in.SessionId, RunID: id, ToolID: in.ToolId, WorkDir: work, ReadOnly: readOnly, ExecSpecBase: sandbox.ExecSpec{ProfileID: "default", Layout: layout.ForTool(in.ToolId)}}
		g.configureAgentTurn(ctx, in, &turn)
		g.ensureNativeScope(in, &turn)
		g.configureContinuation(in, &turn, g.cfg.Policy.Snapshot())
		actual = turn.Thread
		account := "account"
		if in.ToolId != "codex" {
			account = actual.Account
		}
		g.recordNativeThread(in.SessionId, id, &adapters.ThreadReference{Account: account, ThreadID: "native", TurnID: "turn-" + in.Prompt})
		return parsedCLIOutput{Text: "answer"}, nil
	}
	op := clefpb.ClefOp_CLEF_OP_SESSION_SEND
	if req.ReplaceEventSeq > 0 {
		op = clefpb.ClefOp_CLEF_OP_SESSION_REVISE
	}
	peer := PeerContext{Principal: auth.Principal{Kind: "local"}, Transport: "unix-socket"}
	if _, err := invokeKeyedPeerOp(t, g, peer, op, req, req.Prompt); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	if actual == nil || g.runSnapshot(req.SessionId).GetStatus() != "done" {
		t.Fatal("missing native binding")
	}
	return actual
}

func TestNativeContinuationAfterGatewayRestart(t *testing.T) {
	home, user := t.TempDir(), t.TempDir()
	g := openTestProjectGateway(t, home, user)
	s, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	req := &clefpb.SendPromptRequest{SessionId: s.Id, ToolId: "codex", WorkspaceMode: "discuss", Prompt: "first"}
	if ref := recordColdTurn(t, g, req); ref.ThreadID != "" || ref.Account != "" {
		t.Fatalf("unexpected prior thread: %+v", ref)
	}
	if err := g.Close(); err != nil {
		t.Fatal(err)
	}
	g = openTestProjectGateway(t, home, user)
	defer func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	}()
	req.Prompt = "second"
	if ref := recordColdTurn(t, g, req); ref.ThreadID != "native" || ref.Account != "account" || ref.TurnID != "turn-first" || ref.Fork {
		t.Fatalf("cold resume: %+v", ref)
	}
	run := g.runSnapshot(s.Id)
	current := g.sessionSnapshot(s.Id)
	if run == nil || current == nil {
		t.Fatal("missing resumed session or turn")
	}
	req.ExpectedRevision = current.Revision
	req.Prompt, req.ReplaceEventSeq, req.ReplaceBlockId = "correction", run.AcceptedSeq, "blk-u-"+run.RunId
	if ref := recordColdTurn(t, g, req); !ref.Fork || ref.TurnID != "turn-first" || ref.ThreadID != "native" {
		t.Fatalf("resumed discarded history: %+v", ref)
	}
}

func TestBranchFirstWriteUsesReviewedParent(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	g.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "done"}, nil
	}
	f.conversationTurn(t, "initial")
	events, err := g.cfg.Sessions.Replay(f.thread.Id, 0)
	if err != nil || len(events) == 0 {
		t.Fatalf("empty thread: %v", err)
	}
	linked := f.branch(t, "side_chat", events[0])
	f.write(t, "README.md", "changed in parent")
	status := &clefpb.GitStatusRequest{ProjectId: linked.ProjectId, SessionId: linked.Id, InspectBaseline: true}
	if _, err := invokePeerOp(t, g, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_GIT_STATUS, status); err == nil {
		t.Fatal("unverified peer inspected a linked baseline")
	}
	inspect := func() string {
		t.Helper()
		var out clefpb.GitStatusResponse
		callGatewayTestRPC(t, f.client, "inspect-linked", clefpb.ClefOp_CLEF_OP_GIT_STATUS, status, &out)
		if out.BaselineRevision == "" || out.Branch != f.thread.Branch {
			t.Fatalf("wrong source: %+v", &out)
		}
		return out.BaselineRevision
	}
	req := &clefpb.SendPromptRequest{SessionId: linked.Id, WorkspaceMode: "write", BaselineMode: "current", BaselineRevision: inspect()}
	f.write(t, "README.md", "updated in parent")
	if _, err := g.preparePromptWorkspace(t.Context(), linked, req); err == nil {
		t.Fatal("accepted a stale linked baseline")
	}
	req.BaselineRevision = inspect()
	newSession, err := g.preparePromptWorkspace(t.Context(), linked, req)
	if err != nil {
		t.Fatal(err)
	}
	dir, err := g.resolveWritableSessionDir(linked.ProjectId, linked.Id)
	if err != nil || dir != newSession.WorktreePath || dir == f.repo || dir == f.thread.WorktreePath {
		t.Fatalf("not an isolated copy: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "README.md"))
	if err != nil || string(data) != "updated in parent" {
		t.Fatalf("wrong baseline: %s, %v", data, err)
	}
	if callPipeRPC(t, f.client, "inspect-again", clefpb.ClefOp_CLEF_OP_GIT_STATUS, status).Ok {
		t.Fatal("inspection still treated the independent copy as linked")
	}
}

func TestProfileThreadRecovery(t *testing.T) {
	for _, tool := range []string{"claude", "gemini", "pi", "agy", "opencode", "qwen", "grok", "dsh"} {
		t.Run(tool, func(t *testing.T) {
			home, user := t.TempDir(), t.TempDir()
			g := openTestProjectGateway(t, home, user)
			session, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: tool})
			if err != nil {
				t.Fatal(err)
			}
			in := &clefpb.SendPromptRequest{SessionId: session.Id, ToolId: tool, WorkspaceMode: "discuss", Prompt: "first"}
			first := recordColdTurn(t, g, in)
			if err := g.Close(); err != nil {
				t.Fatal(err)
			}
			if first.Account == "" || first.ThreadID != "" {
				t.Fatal("missing scoped account")
			}
			g = openTestProjectGateway(t, home, user)
			t.Cleanup(func() {
				if err := g.Close(); err != nil {
					t.Error(err)
				}
			})
			in.Prompt = "second"
			next := recordColdTurn(t, g, in)
			if next.Account != first.Account || next.ThreadID != "native" || next.TurnID != "turn-first" {
				t.Fatalf("restart lost reference: %+v", next)
			}
			if names := profileAuthFiles(tool); len(names) > 0 {
				replaceProfileCredential(t, g, in, names[0], next.Account)
			}
		})
	}
}

func replaceProfileCredential(t *testing.T, g *Gateway, req *clefpb.SendPromptRequest, name, previous string) {
	t.Helper()
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(layout.ForTool(req.ToolId).ProfileHome("default"), name)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("new credential"), 0o600); err != nil {
		t.Fatal(err)
	}
	req.Prompt = "after rotation"
	next := recordColdTurn(t, g, req)
	if next.Account == "" || next.Account == previous || next.ThreadID != "" || next.TurnID != "" {
		t.Fatal("reused a reference after the account changed")
	}
}

func TestProfileBindingIsolation(t *testing.T) {
	home := t.TempDir()
	base := adapters.TurnRequest{SessionID: "s", ToolID: "claude", WorkDir: home, ExecSpecBase: sandbox.ExecSpec{ProfileID: "a"}}
	owner := profileBinding(&base, home)
	for _, change := range []func(*adapters.TurnRequest){
		func(p *adapters.TurnRequest) { p.SessionID = "t" },
		func(p *adapters.TurnRequest) { p.ExecSpecBase.ProfileID = "b" },
		func(p *adapters.TurnRequest) {
			p.Env = map[string]string{"ANTHROPIC_BASE_URL": "https://other.invalid"}
		},
		func(p *adapters.TurnRequest) { p.ToolID = "pi" },
	} {
		candidate := base
		change(&candidate)
		candidate.Thread = &adapters.ThreadReference{Account: owner, ThreadID: "other", TurnID: "turn"}
		(&Gateway{}).bindProfileThread(&candidate, sessionlog.ThreadHistory{}, home)
		if candidate.Thread.ThreadID != "" || candidate.Thread.Account == owner {
			t.Fatal("reused stale session")
		}
	}
}

func TestProfileRoutingChange(t *testing.T) {
	for _, tc := range []struct {
		id, file, metadata, config, rewritten, changed string
	}{
		{"qwen", ".qwen/settings.json", `{"$version":2}`, `{"env":{"KEY":"first"},"model":{"name":"demo"}}`,
			`{"$version":2, "model": {"name":"demo"}, "env": {"KEY":"first"}}`,
			`{"$version":2, "model": {"name":"demo"}, "env": {"KEY":"other"}}`},
		{"grok", ".grok/config.toml", "marketplace.default_skills_installs_purged = true", `api_key = "first"`, `api_key = "first"
[marketplace]
default_skills_installs_purged = true`, `api_key = "other"
[marketplace]
default_skills_installs_purged = true`},
	} {
		t.Run(tc.id, func(t *testing.T) {
			home := t.TempDir()
			req := adapters.TurnRequest{ToolID: tc.id, SessionID: "session"}
			name := filepath.Join(home, tc.file)
			if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
				t.Fatal(err)
			}
			timestamp := time.Unix(1000, 0)
			write := func(content string) string {
				t.Helper()
				if err := os.WriteFile(name, []byte(content), 0o600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(name, timestamp, timestamp); err != nil {
					t.Fatal(err)
				}
				return profileBinding(&req, home)
			}
			if write("invalid !") != "" || write(strings.Repeat(" ", 1<<20)+tc.config) != "" {
				t.Error("unreadable profile configuration allowed native session reuse")
			}
			first := write(tc.config)
			if first == "" || first != write(tc.rewritten) {
				t.Error("cosmetic configuration update discarded the session")
			}
			if next := write(tc.changed); next == "" || next == first {
				t.Error("same-size credential replacement reused the old session")
			}
			if err := os.Remove(name); err != nil {
				t.Fatal(err)
			}
			missing := profileBinding(&req, home)
			if missing == "" || missing == first || missing != write(tc.metadata) {
				t.Error("initial profile metadata changed the account")
			}
			if err := os.Remove(name); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(filepath.Join(t.TempDir(), "settings"), name); err != nil {
				t.Fatal(err)
			}
			if profileBinding(&req, home) != "" {
				t.Error("followed a settings link")
			}
		})
	}
}
