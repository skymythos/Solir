package clef

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

type proposalQueueFixture struct {
	*waveTestEnv
	first   *clefpb.SendPromptResponse
	item    *clefpb.SessionQueueUpsertRequest
	calls   []*clefpb.SendPromptRequest
	release func()
}

func (env *waveTestEnv) offerQueuedCard(ctx context.Context, req *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
	if req.WorkspaceMode != proposeMode {
		return proposalTestHook(ctx, req)
	}
	input, err := json.Marshal(map[string]string{"title": "Inspect", "prompt": req.Prompt})
	if err != nil {
		return parsedCLIOutput{}, err
	}
	ctx = context.WithValue(ctx, coordinatorRequestKey{}, env.gw.dispatchRun(env.mainID))
	if _, err = env.gw.executeCoordinatorTool(ctx, env.project.Id, env.mainID, proposalTool, input); err != nil {
		return parsedCLIOutput{}, err
	}
	return proposalTestHook(ctx, req)
}

func pendingProposal(t *testing.T, outcome error) *proposalQueueFixture {
	t.Helper()
	f := &proposalQueueFixture{waveTestEnv: newWaveTestEnv(t)}
	started, hold := make(chan struct{}), make(chan struct{})
	f.release = sync.OnceFunc(func() { close(hold); f.gw.asyncWG.Wait() })
	t.Cleanup(f.release)
	f.gw.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		f.calls = append(f.calls, proto.CloneOf(in))
		if len(f.calls) != 1 {
			return f.offerQueuedCard(ctx, in)
		}
		close(started)
		select {
		case <-hold:
			return parsedCLIOutput{Text: "Ready"}, outcome
		case <-ctx.Done():
			return parsedCLIOutput{}, ctx.Err()
		}
	}
	in := &clefpb.SendPromptRequest{SessionId: f.mainID, ToolId: "claude", WorkspaceMode: proposeMode, Prompt: "Plan the first task", Model: "initial", Effort: "high"}
	first, err := submitProjectRequest(t, f.waveTestEnv, in, "initial")
	if err != nil {
		t.Fatal(err)
	}
	f.first = first
	select {
	case <-started:
	case <-t.Context().Done():
		t.Fatal("main turn was never dispatched")
	}
	f.item = &clefpb.SessionQueueUpsertRequest{
		SessionId: f.mainID, Prompt: "Plan the next task", ItemId: "next", Model: "new-model", Effort: "low",
		Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE,
		FollowUp: &clefpb.FollowUpContext{RunId: first.RunId, ToolId: in.ToolId, WorkspaceMode: proposeMode},
	}
	return f
}

func (f *proposalQueueFixture) enqueue(t *testing.T, in *clefpb.SessionQueueUpsertRequest) error {
	t.Helper()
	_, err := invokeKeyedPeerOp(t, f.gw, recoveryPeer().peer, clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, in, "queue-"+in.ItemId)
	return err
}

func (f *proposalQueueFixture) recovery(t *testing.T) *clefpb.SessionQueueRecoverRequest {
	t.Helper()
	return &clefpb.SessionQueueRecoverRequest{SessionId: f.mainID, ItemId: f.item.ItemId, Prompt: f.item.Prompt, ExpectedRunId: f.first.RunId, ExpectedEpoch: requireSessionSnapshot(t, f.gw, f.mainID).Epoch, Action: queueResume}
}

func TestQueuedProposalDelivery(t *testing.T) {
	f := pendingProposal(t, nil)
	if err := f.enqueue(t, f.item); err != nil {
		t.Fatal(err)
	}
	next := proto.CloneOf(f.item)
	next.ItemId, next.Prompt, next.Model, next.Effort = "auto", "Review the results", "auto", ""
	if err := f.enqueue(t, next); err != nil {
		t.Fatal(err)
	}
	if err := f.enqueue(t, next); err == nil {
		t.Fatal("duplicate queue item accepted")
	}
	if active := f.gw.runSnapshot(f.mainID); active == nil || active.Model != "initial" || active.Effort != "high" || active.RunId != f.first.RunId {
		t.Fatal("queued selection changed the active turn")
	}
	f.release()
	if len(f.calls) != 3 || len(f.gw.orch.ListQueue(f.mainID)) != 0 {
		t.Fatalf("unexpected dispatch count %d", len(f.calls))
	}
	for i, item := range []*clefpb.SessionQueueUpsertRequest{f.item, next} {
		sent := f.calls[i+1]
		if sent.Prompt != item.Prompt || sent.WorkspaceMode != proposeMode || sent.Model != item.Model || sent.Effort != item.Effort {
			t.Fatalf("wrong selection for %s: %v", item.ItemId, sent)
		}
		ev, ok := f.gw.cfg.Sessions.RecordedEvent(f.mainID, "queue-"+item.ItemId)
		if !ok || ev.Run == nil || ev.Run.Mode != proposeMode || ev.Run.Model != item.Model || ev.Run.Effort != item.Effort {
			t.Fatal("queue receipt lost its model or mode")
		}
	}
	if cards := f.gw.orch.ListAllSubagents(); len(cards) != 2 || len(f.gw.sessionsMeta) != 1 {
		t.Fatalf("queued plans created unexpected threads: %v", cards)
	}
	if _, err := requestRecovery(t, f.gw, recoveryPeer(), f.recovery(t)); err == nil {
		t.Fatal("duplicate delivery allowed")
	}
}

func TestQueuedProposalBlankAuto(t *testing.T) {
	f := pendingProposal(t, nil)
	f.item.Model, f.item.Effort = "", ""
	if err := f.enqueue(t, f.item); err != nil {
		t.Fatal(err)
	}
	f.release()
	if len(f.calls) != 2 {
		t.Fatal("missing automatic turn")
	}
	sent := f.calls[1]
	if sent.ToolId != f.item.FollowUp.ToolId || sent.Model != "" || sent.Effort != "" {
		t.Fatal("automatic request inherited the pinned model or high effort")
	}
	if latest := f.gw.cfg.Sessions.History(f.mainID).Successful; latest.Model != "" || latest.Effort != "" || latest.ID == f.first.RunId {
		t.Fatal("automatic turn persisted the previous choice")
	}
}

func TestQueuedProposalGuards(t *testing.T) {
	f := pendingProposal(t, nil)
	peer := recoveryPeer().peer
	f.item.Model, f.item.Effort = "initial", "high"
	if _, err := invokeKeyedPeerOp(t, f.gw, PeerContext{Transport: "tcp"}, clefpb.ClefOp_CLEF_OP_SESSION_QUEUE_UPSERT, f.item, "remote"); err == nil {
		t.Fatal("remote enqueue accepted")
	}
	for _, mutate := range []func(*clefpb.FollowUpContext){
		func(x *clefpb.FollowUpContext) { x.RunId = "other" },
		func(x *clefpb.FollowUpContext) { x.ToolId = "codex" },
		func(x *clefpb.FollowUpContext) { x.WorkspaceMode = "coordinate" },
		func(x *clefpb.FollowUpContext) { x.WorkspaceMode = startThreadsMode },
		func(x *clefpb.FollowUpContext) { x.AgentProfileId = new("alternate") },
	} {
		invalid := proto.CloneOf(f.item)
		mutate(invalid.FollowUp)
		if err := f.enqueue(t, invalid); err == nil {
			t.Fatal("unbound enqueue accepted")
		}
	}
	if err := f.enqueue(t, f.item); err != nil {
		t.Fatal(err)
	}
	for _, steer := range []*clefpb.SessionSteerRequest{
		{SessionId: f.mainID, Prompt: f.item.Prompt, ExpectedRunId: f.first.RunId, QueueItemId: f.item.ItemId},
		{SessionId: f.mainID, Prompt: "Steer", ExpectedRunId: f.first.RunId},
		{SessionId: f.mainID, Prompt: "Legacy steer"},
	} {
		if _, err := invokeKeyedPeerOp(t, f.gw, peer, clefpb.ClefOp_CLEF_OP_SESSION_STEER, steer, "steer"); err == nil {
			t.Fatal("project proposal steered a running turn")
		}
	}
	fork := &clefpb.ForkSessionRequest{SessionId: f.mainID, WorktreeMode: "side_chat", QueueItemId: f.item.ItemId, QueueRunId: f.first.RunId, QueuePrompt: f.item.Prompt}
	if _, err := invokeKeyedPeerOp(t, f.gw, peer, clefpb.ClefOp_CLEF_OP_SESSION_FORK, fork, "move"); err == nil {
		t.Fatal("queued proposal moved to side chat")
	}
	if len(f.gw.orch.ListQueue(f.mainID)) != 1 || len(f.gw.sessionsMeta) != 1 {
		t.Fatal("rejected action changed project state")
	}
	f.release()
	if len(f.calls) != 2 || f.calls[1].Model != "initial" || f.calls[1].Effort != "high" {
		t.Fatal("same model was not delivered as a separate turn")
	}
}

func TestQueuedProposalExplicitResume(t *testing.T) {
	for _, outcome := range []error{context.Canceled, errors.New("provider unavailable")} {
		t.Run(outcome.Error(), func(t *testing.T) {
			f := pendingProposal(t, outcome)
			if err := f.enqueue(t, f.item); err != nil {
				t.Fatal(err)
			}
			f.release()
			if len(f.calls) != 1 || len(f.gw.orch.ListQueue(f.mainID)) != 1 {
				t.Fatal("interrupted proposal advanced automatically")
			}
			req := f.recovery(t)
			req.ExpectedEpoch++
			if _, err := requestRecovery(t, f.gw, recoveryPeer(), req); err == nil {
				t.Fatal("stale recovery allowed")
			}
			if _, err := requestRecovery(t, f.gw, recoveryPeer(), f.recovery(t)); err != nil {
				t.Fatal(err)
			}
			f.gw.asyncWG.Wait()
			if len(f.calls) != 2 || f.calls[1].Model != f.item.Model || len(f.gw.orch.ListQueue(f.mainID)) != 0 {
				t.Fatal("explicit resume did not send the chosen model")
			}
		})
	}
}

func TestQueuedProposalRequiresOriginalReceiver(t *testing.T) {
	f := pendingProposal(t, nil)
	if err := f.enqueue(t, f.item); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SOLIR_MAGPIE_MODEL", "codex/different-destination")
	f.release()
	if len(f.calls) != 1 || len(f.gw.orch.ListQueue(f.mainID)) != 1 {
		t.Fatal("automatic proposal reached another receiver")
	}
	if _, err := requestRecovery(t, f.gw, recoveryPeer(), f.recovery(t)); err == nil {
		t.Fatal("resume bypassed receiver binding")
	}
	t.Setenv("SOLIR_MAGPIE_MODEL", "")
	if _, err := submitProjectRequest(t, f.waveTestEnv, &clefpb.SendPromptRequest{SessionId: f.mainID, ToolId: "claude", WorkspaceMode: proposeMode, Prompt: "Different request"}, "later"); err != nil {
		t.Fatal(err)
	}
	f.gw.asyncWG.Wait()
	if _, err := requestRecovery(t, f.gw, recoveryPeer(), f.recovery(t)); err == nil {
		t.Fatal("a different run consumed the original queue")
	}
	if len(f.calls) != 2 || len(f.gw.orch.ListQueue(f.mainID)) != 1 {
		t.Fatal("stale queue mutation")
	}
}

func revisionForProposal(t *testing.T, g *Gateway, sid string, source *clefpb.SendPromptResponse, prompt string) *clefpb.SendPromptRequest {
	t.Helper()
	return &clefpb.SendPromptRequest{
		SessionId: sid, ToolId: "claude", WorkspaceMode: proposeMode, Prompt: prompt, Model: "revised-model", Effort: "low",
		ReplaceEventSeq: source.UserEventSeq, ReplaceBlockId: "blk-u-" + source.RunId, ExpectedRevision: requireSessionSnapshot(t, g, sid).Revision,
	}
}

func reviseProposal(t *testing.T, g *Gateway, in *clefpb.SendPromptRequest, key string) (*clefpb.SendPromptResponse, error) {
	t.Helper()
	result, err := invokeKeyedPeerOp(t, g, recoveryPeer().peer, clefpb.ClefOp_CLEF_OP_SESSION_REVISE, in, key)
	if err != nil {
		return nil, err
	}
	return result.(*clefpb.SendPromptResponse), nil
}

func TestQueuedProposalRevision(t *testing.T) {
	for _, mode := range []string{proposeMode, "read", "discuss"} {
		t.Run(mode, func(t *testing.T) {
			env := newWaveTestEnv(t)
			g := env.gw
			var calls []*clefpb.SendPromptRequest
			g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
				calls = append(calls, proto.CloneOf(in))
				return env.offerQueuedCard(ctx, in)
			}
			source, err := submitProjectRequest(t, env, &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "claude", WorkspaceMode: mode, Prompt: "Plan the review"}, "original")
			if err != nil {
				t.Fatal(err)
			}
			g.asyncWG.Wait()
			before := requireSessionSnapshot(t, g, env.mainID)
			change := revisionForProposal(t, g, env.mainID, source, "Plan the review")
			change.KeepResponses = true
			repeat, err := reviseProposal(t, g, change, "revision")
			if err != nil {
				t.Fatal(err)
			}
			g.asyncWG.Wait()
			replay, err := reviseProposal(t, g, change, "revision")
			if err != nil || replay.RunId != repeat.RunId {
				t.Fatalf("missing revision receipt: %v", err)
			}
			edit := revisionForProposal(t, g, env.mainID, repeat, "Check the review")
			edit.Model, edit.Effort = "", ""
			if _, err = reviseProposal(t, g, edit, "edit"); err != nil {
				t.Fatal(err)
			}
			g.asyncWG.Wait()
			after := requireSessionSnapshot(t, g, env.mainID)
			if len(calls) != 3 || after.Epoch != before.Epoch+2 || after.LatestRun == nil || after.LatestRun.Status != sessionlog.RunDone || len(g.sessionsMeta) != 1 {
				t.Fatal("wrong revision or duplicate execution")
			}
			for i, expected := range []*clefpb.SendPromptRequest{change, edit} {
				call := calls[i+1]
				if call.WorkspaceMode != mode || call.ToolId != expected.ToolId || call.Model != expected.Model || call.Effort != expected.Effort {
					t.Fatalf("historical scope changed: %v", call)
				}
			}
			assertRevisedCards(t, g, mode, after)
		})
	}
}

func assertRevisedCards(t *testing.T, g *Gateway, mode string, after *clefpb.Session) {
	t.Helper()
	current := 0
	for _, card := range g.orch.ListAllSubagents() {
		if card.GetProposal().GetEpoch() == after.Epoch && card.RunId == after.LatestRun.RunId && card.Status == clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING {
			current++
		}
	}
	if (mode == proposeMode && current != 1) || (mode != proposeMode && current != 0) {
		t.Fatalf("unexpected cards after revising %s: %d", mode, current)
	}
}

func TestQueuedProposalNoImplicitStart(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	ids := suggestTestThreads(t, env, "plan", map[string]any{"title": "Inspect", "prompt": "Read source"})
	original := requireSessionSnapshot(t, g, env.mainID)
	if original.LatestRun == nil {
		t.Fatal("missing original proposal run")
	}
	source := &clefpb.SendPromptResponse{UserEventSeq: original.LatestRun.AcceptedSeq, RunId: original.LatestRun.RunId}
	req := revisionForProposal(t, g, env.mainID, source, "Start")
	req.ThreadStarts = []*clefpb.ThreadStart{{ProposalId: ids[0]}}
	for _, mode := range []string{proposeMode, startThreadsMode, "read", "coordinate"} {
		req.WorkspaceMode = mode
		if _, err := reviseProposal(t, g, req, "revise-start"); err == nil {
			t.Fatal("revision authorized assignment starts")
		}
	}
	if _, err := g.sendSessionPrompt(t.Context(), recoveryPeer(), startTestThreads(env, ids...), "implicit"); err == nil {
		t.Fatal("internal send authorized starts")
	}
	for _, mode := range []string{"coordinate", startThreadsMode} {
		queued := &clefpb.QueuedMessage{Id: "forged", SessionId: env.mainID, Prompt: "Start", FollowUp: &clefpb.FollowUpContext{ToolId: "claude", WorkspaceMode: mode, RunId: source.RunId}}
		if err := g.sendQueueTurn(t.Context(), recoveryPeer(), queued, source.RunId, false); err == nil {
			t.Fatal("queued control accepted")
		}
	}
	if g.orch.Proposal(ids[0]).Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING || len(g.sessionsMeta) != 1 || requireSessionSnapshot(t, g, env.mainID).Revision != original.Revision {
		t.Fatal("denied action changed proposal or thread state")
	}
}

func TestQueuedProposalCancelledAction(t *testing.T) {
	f := pendingProposal(t, nil)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	payload, err := proto.Marshal(f.item)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.gw.opSessionQueueUpsert(ctx, recoveryPeer(), &clefpb.RpcRequest{Payload: payload}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled queue: %v", err)
	}
	f.release()
	if len(f.calls) != 1 || len(f.gw.orch.ListQueue(f.mainID)) != 0 {
		t.Fatal("cancelled queue started an action")
	}
	req := revisionForProposal(t, f.gw, f.mainID, f.first, "edited")
	payload, err = proto.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.gw.opSessionRevise(ctx, recoveryPeer(), &clefpb.RpcRequest{Payload: payload, IdempotencyKey: "cancelled"}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled edit: %v", err)
	}
	if requireSessionSnapshot(t, f.gw, f.mainID).Revision != req.ExpectedRevision {
		t.Fatal("cancelled revision changed history")
	}
}

func TestQueuedProposalRevisionBinding(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.toolExecHook = env.offerQueuedCard
	first, err := submitProjectRequest(t, env, &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "claude", WorkspaceMode: proposeMode, Prompt: "Original"}, "original")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	edit := revisionForProposal(t, g, env.mainID, first, "updated")
	for _, mutate := range []func(*clefpb.SendPromptRequest){
		func(x *clefpb.SendPromptRequest) { x.ToolId = "codex" },
		func(x *clefpb.SendPromptRequest) { x.WorkspaceMode = "read" },
		func(x *clefpb.SendPromptRequest) { x.AgentProfileId = new("different") },
		func(x *clefpb.SendPromptRequest) { x.ExpectedRevision = "stale" },
		func(x *clefpb.SendPromptRequest) { x.KeepResponses = true },
	} {
		invalid := proto.CloneOf(edit)
		mutate(invalid)
		if _, err := reviseProposal(t, g, invalid, "wrong"); err == nil {
			t.Fatal("invalid revision accepted")
		}
	}
	if _, err := invokeKeyedPeerOp(t, g, PeerContext{Transport: "tcp"}, clefpb.ClefOp_CLEF_OP_SESSION_REVISE, edit, "remote"); err == nil {
		t.Fatal("remote revision accepted")
	}
	if requireSessionSnapshot(t, g, env.mainID).Revision != edit.ExpectedRevision {
		t.Fatal("failed revision modified history")
	}
	appendReviewedTurn(t, env, "reviewed", "claude")
	edit.ExpectedRevision = requireSessionSnapshot(t, g, env.mainID).Revision
	if _, err := reviseProposal(t, g, edit, "before-handoff"); err == nil {
		t.Fatal("revision reopened withheld history")
	}
	h := g.cfg.Sessions.History(env.mainID)
	target := &clefpb.SendPromptResponse{RunId: h.Latest.ID, UserEventSeq: h.Latest.AcceptedSeq}
	if _, err := reviseProposal(t, g, revisionForProposal(t, g, env.mainID, target, "new discussion"), "after-handoff"); err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	changed := g.cfg.Sessions.History(env.mainID)
	if changed.Reviewed == "" || changed.First.Seq != h.First.Seq {
		t.Fatal("editing the first reviewed request opened prior context")
	}
}

func TestQueuedProposalNoVerificationThroughRevision(t *testing.T) {
	env := newWaveTestEnv(t)
	g := env.gw
	g.toolExecHook = proposalTestHook
	first, err := submitProjectRequest(t, env, &clefpb.SendPromptRequest{SessionId: env.mainID, ToolId: "claude", WorkspaceMode: "read", Prompt: "Read only"}, "read")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	req := revisionForProposal(t, g, env.mainID, first, "/verify branch")
	if _, err = reviseProposal(t, g, req, "verify"); err == nil {
		t.Fatal("legacy read revision attempted verification")
	}
	if requireSessionSnapshot(t, g, env.mainID).Revision != req.ExpectedRevision {
		t.Fatal("rejected verification changed history")
	}
}
