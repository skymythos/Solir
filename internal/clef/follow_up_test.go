package clef

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"google.golang.org/protobuf/proto"
)

func TestFollowUpAdmission(t *testing.T) {
	for _, tc := range []struct {
		name    string
		outcome error
		want    []string
	}{
		{"done", nil, []string{"first", "third", "second"}},
		{"stopped", context.Canceled, []string{"first"}},
		{"failed", errors.New("runtime failed"), []string{"first"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g, sid := relayThread(t)
			release := make(chan struct{})
			started := make(chan struct{})
			var sent []string
			g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
				sent = append(sent, in.Prompt)
				if in.Prompt != "first" {
					return parsedCLIOutput{Text: "ok"}, nil
				}
				close(started)
				select {
				case <-release:
					return parsedCLIOutput{Text: "ok"}, tc.outcome
				case <-ctx.Done():
					return parsedCLIOutput{}, ctx.Err()
				}
			}
			conn := &peerConn{}
			conn.peer.Transport = "unix-socket"
			run, err := g.sendSessionPrompt(t.Context(), conn, &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", WorkspaceMode: "discuss", Prompt: "first"}, "initial")
			if err != nil {
				t.Fatal(err)
			}
			<-started
			queueTestFollowUps(t, g, conn, sid, run.RunId)
			checkQueuedSteer(t, g, conn, sid, run.RunId)
			close(release)
			g.asyncWG.Wait()
			if !slices.Equal(sent, tc.want) {
				t.Fatalf("sent %v, want %v", sent, tc.want)
			}
			if len(g.orch.ListQueue(sid)) != 3-len(tc.want) {
				t.Fatal("incorrect pending messages")
			}
		})
	}
}

func queueTestFollowUps(t *testing.T, g *Gateway, conn *peerConn, sid, id string) {
	t.Helper()
	change := func(peer *peerConn, in *clefpb.SessionQueueUpsertRequest) error {
		payload, err := proto.Marshal(in)
		if err != nil {
			return err
		}
		_, err = g.opSessionQueueUpsert(t.Context(), peer, &clefpb.RpcRequest{Payload: payload})
		return err
	}
	req := &clefpb.SessionQueueUpsertRequest{SessionId: sid, ItemId: "second", Prompt: "second", Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE, FollowUp: &clefpb.FollowUpContext{ToolId: "claude", WorkspaceMode: "discuss", RunId: "stale"}}
	if change(conn, req) == nil {
		t.Fatal("accepted stale run")
	}
	req.FollowUp.RunId = id
	if change(nil, req) == nil {
		t.Fatal("accepted remote follow-up")
	}
	if err := change(conn, req); err != nil {
		t.Fatal(err)
	}
	if change(conn, req) == nil {
		t.Fatal("accepted duplicate")
	}
	req.ItemId = "third"
	req.Prompt = "third"
	if err := change(conn, req); err != nil {
		t.Fatal(err)
	}
	order := &clefpb.SessionQueueUpsertRequest{SessionId: sid, Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_REORDER, OrderedIds: []string{"third", "second"}}
	if change(nil, order) == nil {
		t.Fatal("remote mutation changed delivery")
	}
	if err := change(conn, order); err != nil {
		t.Fatal(err)
	}
}

func checkQueuedSteer(t *testing.T, g *Gateway, conn *peerConn, sid, runID string) {
	t.Helper()
	before := g.orch.ListQueue(sid)
	steer := func(in *clefpb.SessionSteerRequest) (proto.Message, error) {
		return invokeKeyedPeerOp(t, g, conn.peer, clefpb.ClefOp_CLEF_OP_SESSION_STEER, in, "try-steer")
	}
	req := &clefpb.SessionSteerRequest{SessionId: sid, ExpectedRunId: runID, Prompt: "third"}
	for _, f := range []*clefpb.FollowUpContext{
		{RunId: "stale", ToolId: "claude", WorkspaceMode: "discuss"},
		{RunId: runID, ToolId: "codex", WorkspaceMode: "discuss"},
	} {
		req.FollowUp = f
		if _, err := steer(req); err == nil {
			t.Fatalf("accepted invalid context: %v", f)
		}
	}
	req.QueueItemId = "third"
	res, err := steer(req)
	receipt, ok := res.(*clefpb.SessionSteerResponse)
	if err != nil || !ok || !receipt.QueuedInstead {
		t.Fatalf("expected recoverable queue item: %v %v", res, err)
	}
	after := g.orch.ListQueue(sid)
	if !slices.EqualFunc(before, after, func(a, b *clefpb.QueuedMessage) bool { return proto.Equal(a, b) }) {
		t.Fatalf("steering changed the queue: %v", after)
	}
}

type steerTestAdapter struct {
	spyDropAdapter
	started chan struct{}
	release chan struct{}
	result  error
}

func (*steerTestAdapter) Capabilities() adapters.Capabilities {
	return adapters.Capabilities{Plan: adapters.Native, Steer: adapters.Native}
}
func (a *steerTestAdapter) SupportsTool(tool string) bool { return tool == "claude" }
func (a *steerTestAdapter) Steer(_, _ string) error       { return a.result }
func (a *steerTestAdapter) RunTurn(ctx context.Context, _ adapters.TurnRequest, _ adapters.EventSink) (adapters.TurnResult, error) {
	close(a.started)
	select {
	case <-a.release:
		return adapters.TurnResult{}, nil
	case <-ctx.Done():
		return adapters.TurnResult{}, ctx.Err()
	}
}

func TestSteerFallback(t *testing.T) {
	for _, tc := range []struct {
		name   string
		result error
	}{
		{"preparing", adapters.ErrSessionNotActive},
		{"unsupported", adapters.ErrSteerNotSupported},
		{"ambiguous", context.DeadlineExceeded},
		{"delivered", nil},
		{"older client", adapters.ErrSteerNotSupported},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g, sid := relayThread(t)
			a := &steerTestAdapter{started: make(chan struct{}), release: make(chan struct{}), result: tc.result}
			g.adapters = adapters.NewRouter(g.cfg.Driver, a)
			var sent []*clefpb.SendPromptRequest
			g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
				sent = append(sent, proto.CloneOf(in))
				if in.Prompt != "first" {
					return parsedCLIOutput{Text: "ok"}, nil
				}
				req := adapters.TurnRequest{SessionID: sid, ToolID: in.ToolId}
				if errors.Is(tc.result, adapters.ErrSessionNotActive) {
					_, err := a.RunTurn(ctx, req, nil)
					return parsedCLIOutput{Text: "ok"}, err
				}
				_, err := g.adapters.RunTurn(ctx, req, nil)
				return parsedCLIOutput{Text: "ok"}, err
			}
			conn := &peerConn{}
			conn.peer.Transport = "unix-socket"
			first := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", WorkspaceMode: "discuss", Prompt: "first"}
			run, err := g.sendSessionPrompt(t.Context(), conn, first, "initial")
			if err != nil {
				t.Fatal(err)
			}
			<-a.started
			f := &clefpb.FollowUpContext{RunId: run.RunId, ToolId: first.ToolId, WorkspaceMode: first.WorkspaceMode, MountedSkills: []string{a2ui.SkillName}, MountedMcps: []string{"docs"}, CollaborationMode: "plan"}
			req := &clefpb.SessionSteerRequest{SessionId: sid, ExpectedRunId: run.RunId, Prompt: "second", FollowUp: f}
			if tc.name == "older client" {
				req.FollowUp = nil
				f = &clefpb.FollowUpContext{RunId: run.RunId, ToolId: first.ToolId, WorkspaceMode: first.WorkspaceMode, AgentProfileId: new("")}
			}
			res, err := invokeKeyedPeerOp(t, g, conn.peer, clefpb.ClefOp_CLEF_OP_SESSION_STEER, req, "follow")
			pending := g.orch.ListQueue(sid)
			close(a.release)
			g.asyncWG.Wait()
			remaining := g.orch.ListQueue(sid)
			if errors.Is(tc.result, context.DeadlineExceeded) {
				if !errors.Is(err, tc.result) || len(remaining) != 1 || !remaining[0].Uncertain || len(sent) != 1 {
					t.Fatalf("ambiguous steer replayed or lost: %v %v %v", err, remaining, sent)
				}
				return
			}
			if err != nil || len(remaining) != 0 {
				t.Fatalf("steer failed: %v, remaining %v", err, remaining)
			}
			receipt, ok := res.(*clefpb.SessionSteerResponse)
			if !ok {
				t.Fatalf("unexpected steer response %T", res)
			}
			if tc.result == nil {
				if !receipt.Delivered || len(sent) != 1 || len(pending) != 0 {
					t.Fatalf("unexpected delivery: %v %v %v", receipt, pending, sent)
				}
				return
			}
			if !receipt.QueuedInstead || receipt.QueueItemId != "follow" || len(pending) != 1 || pending[0].Uncertain || !proto.Equal(pending[0].FollowUp, f) {
				t.Fatalf("lost fallback context: %v %v", receipt, pending)
			}
			if len(sent) != 2 || sent[1].Prompt != "second" || !slices.Equal(sent[1].MountedSkills, f.MountedSkills) || !slices.Equal(sent[1].MountedMcps, f.MountedMcps) || sent[1].CollaborationMode != f.CollaborationMode {
				t.Fatalf("wrong automatic turn: %v", sent)
			}
		})
	}
}
