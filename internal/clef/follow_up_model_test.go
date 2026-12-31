package clef

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

func TestQueuedModelChange(t *testing.T) {
	for _, tc := range []struct{ name, model, effort string }{
		{"new model", "second-model", "low"},
		{"new effort", "first-model", "high"},
		{"automatic", "auto", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assertNextTurnChoice(t, tc.model, tc.effort)
		})
	}
}

func assertNextTurnChoice(t *testing.T, model, effort string) {
	t.Helper()
	g, sid := relayThread(t)
	started, resume := make(chan struct{}), make(chan struct{})
	release := sync.OnceFunc(func() { close(resume) })
	defer release()
	var sent []*clefpb.SendPromptRequest
	g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		sent = append(sent, proto.CloneOf(in))
		if len(sent) == 1 {
			close(started)
			select {
			case <-resume:
			case <-ctx.Done():
				return parsedCLIOutput{}, ctx.Err()
			}
		}
		return parsedCLIOutput{Text: "Done"}, nil
	}
	peer := PeerContext{Transport: "unix-socket"}
	first := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", WorkspaceMode: "discuss", Prompt: "Check the active thread", Model: "first-model", Effort: "low"}
	receipt, err := g.sendSessionPrompt(t.Context(), &peerConn{peer: peer}, first, "first-model-run")
	if err != nil {
		t.Fatal(err)
	}
	<-started
	turn := g.runSnapshot(sid)
	if turn.GetModel() != first.Model || turn.GetEffort() != first.Effort {
		t.Fatalf("active selection changed: %v", turn)
	}
	queue := &clefpb.SessionQueueUpsertRequest{
		SessionId: sid, ItemId: "later", Prompt: "Summarize the result", Model: model, Effort: effort,
		Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE,
		FollowUp: &clefpb.FollowUpContext{RunId: receipt.RunId, ToolId: first.ToolId, WorkspaceMode: first.WorkspaceMode},
	}
	if _, err := invokeKeyedPeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, queue, "later-model"); err != nil {
		t.Fatal(err)
	}
	steer := &clefpb.SessionSteerRequest{SessionId: sid, QueueItemId: queue.ItemId, Prompt: queue.Prompt, ExpectedRunId: receipt.RunId}
	if _, err := invokeKeyedPeerOp(t, g, peer, clefpb.ClefOp_CLEF_OP_SESSION_STEER, steer, "steer-model"); err == nil || err.Error() != "queued follow-up requires a new turn" {
		t.Fatalf("cross-selection steering: %v", err)
	}
	if len(g.orch.ListQueue(sid)) != 1 {
		t.Fatal("rejected steer lost the next selection")
	}
	release()
	g.asyncWG.Wait()
	if len(sent) != 2 || sent[1].Model != model || sent[1].Effort != effort || sent[1].Prompt != queue.Prompt || len(g.orch.ListQueue(sid)) != 0 {
		t.Fatalf("next turn selection missing: %v", sent)
	}
	last := g.runSnapshot(sid)
	if last.GetModel() != model || last.GetEffort() != effort {
		t.Fatalf("completed selection mismatch: %v", last)
	}
}

func TestApprovedChildDeliversQueuedModel(t *testing.T) {
	for _, mode := range []string{"read", "write"} {
		t.Run(mode, func(t *testing.T) { approvedChildQueue(t, mode) })
	}
}

func approvedChildQueue(t *testing.T, mode string) {
	t.Helper()
	env := newWaveTestEnv(t)
	g := env.gw
	ids := suggestTestThreads(t, env, "plan-and-queue", map[string]any{"title": "Inspect", "prompt": "Study the public interface", "cli": "codex", "model": "original", "use_worktree": mode == "write"})
	started := make(chan string, 1)
	resume := make(chan struct{})
	release := sync.OnceFunc(func() { close(resume) })
	defer release()
	var received []*clefpb.SendPromptRequest
	g.toolExecHook = func(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		if req.SessionId == env.mainID {
			return proposalTestHook(ctx, req)
		}
		received = append(received, proto.CloneOf(req))
		if len(received) == 1 {
			started <- req.SessionId
			select {
			case <-resume:
			case <-ctx.Done():
				return parsedCLIOutput{}, ctx.Err()
			}
		}
		return proposalTestHook(ctx, req)
	}
	if _, err := submitProjectRequest(t, env, startTestThreads(env, ids[0]), "start-and-queue"); err != nil {
		t.Fatal(err)
	}
	var sid string
	select {
	case sid = <-started:
	case <-t.Context().Done():
		t.Fatal("missing child turn")
	}
	if mode == "write" {
		root := requireSessionSnapshot(t, g, sid).WorktreePath
		if root == "" {
			t.Fatal("missing isolated workspace")
		}
		if err := os.WriteFile(filepath.Join(root, "queued.txt"), []byte("Approved edit\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	active := g.runSnapshot(sid)
	if active == nil || active.Model != "original" {
		t.Fatalf("bad initial selection %v", active)
	}
	queued := &clefpb.SessionQueueUpsertRequest{
		SessionId: sid, ItemId: "user-next", Prompt: "What is the next action?", Model: "next", Effort: "high",
		Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE,
		FollowUp: &clefpb.FollowUpContext{RunId: active.RunId, ToolId: active.ToolId, WorkspaceMode: mode},
	}
	if _, err := invokeKeyedPeerOp(t, g, PeerContext{Transport: "unix-socket"}, clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, queued, "queue-against-dispatch"); err != nil {
		t.Fatal(err)
	}
	release()
	g.asyncWG.Wait()
	if item := g.orch.Proposal(ids[0]); item.GetProposal().GetChildRunId() != active.GetRunId() {
		t.Fatalf("proposal lost its original run: %v", item)
	}
	if len(received) != 2 || received[1].Model != queued.Model || received[1].Effort != queued.Effort || received[1].Prompt != queued.Prompt || len(g.orch.ListQueue(sid)) != 0 {
		t.Fatalf("approved thread received %d turns, pending %d", len(received), len(g.orch.ListQueue(sid)))
	}
}
