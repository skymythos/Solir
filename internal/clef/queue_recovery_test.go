package clef

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func recoveryPeer() *peerConn {
	conn := &peerConn{}
	conn.peer.Transport = "unix-socket"
	conn.peer.Principal.Kind = "local"
	return conn
}

func requestRecovery(t *testing.T, g *Gateway, conn *peerConn, in *clefpb.SessionQueueRecoverRequest) (string, error) {
	t.Helper()
	payload, err := proto.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	msg, err := g.opSessionQueueRecover(t.Context(), conn, &clefpb.RpcRequest{Payload: payload})
	if err != nil {
		return "", err
	}
	return msg.(*clefpb.SessionQueueRecoverResponse).Status, nil
}

func TestMissingQueueTargetCannotResumeOrMove(t *testing.T) {
	g, sid := relayThread(t)
	parent := requireSessionSnapshot(t, g, sid)
	request := &clefpb.SessionQueueRecoverRequest{SessionId: sid, ItemId: "gone", Action: queueResume, ExpectedEpoch: parent.Epoch}
	if status, err := requestRecovery(t, g, recoveryPeer(), request); err == nil || status != "" {
		t.Fatal("missing item resumed", status, err)
	}
	child := &clefpb.Session{Id: "child", SideChat: true}
	if item, err := g.sideQueueItem(parent, child, &clefpb.ForkSessionRequest{QueueItemId: request.ItemId}); err == nil || item != nil {
		t.Fatal("missing item moved", item, err)
	}
	if g.followUpRun(sid, "gone") != nil || g.followUpRun(sid, "") != nil || g.turnInProgress(sid) {
		t.Fatal("missing turn accepted a follow-up")
	}
	if g.orch.finishProposal("gone", "run", child.Id, "worker", nil) != nil {
		t.Fatal("missing proposal accepted a late result")
	}
}

func TestQueueTransferRequiresOriginalOwner(t *testing.T) {
	g, sid := relayThread(t)
	parent := requireSessionSnapshot(t, g, sid)
	child := &clefpb.Session{Id: "child", SideChat: true}
	entry := &clefpb.QueuedMessage{Id: "pending", SessionId: "different", Prompt: "Resume"}
	g.orch.mu.Lock()
	g.orch.queues[sid] = []*clefpb.QueuedMessage{entry}
	g.orch.mu.Unlock()
	request := &clefpb.ForkSessionRequest{QueueItemId: entry.Id, QueuePrompt: entry.Prompt}
	if item, err := g.sideQueueItem(parent, child, request); err == nil || item != nil {
		t.Fatal("foreign message moved", item, err)
	}
	if len(g.orch.ListQueue(child.Id)) != 0 || len(g.orch.ListQueue(sid)) != 1 {
		t.Fatal("rejected transfer changed a queue")
	}
}

func TestQueueRecoverySequence(t *testing.T) {
	for _, action := range []string{"resume", "retry", "dismiss"} {
		t.Run(action, func(t *testing.T) {
			g, sid := relayThread(t)
			started, closeTurn := make(chan struct{}), make(chan struct{})
			var sent []string
			g.toolExecHook = func(ctx context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
				sent = append(sent, in.Prompt)
				if in.Prompt == "first" {
					close(started)
					select {
					case <-closeTurn:
					case <-ctx.Done():
						return parsedCLIOutput{}, ctx.Err()
					}
					return parsedCLIOutput{}, errors.New("interrupted")
				}
				return parsedCLIOutput{Text: "ok"}, nil
			}
			conn := recoveryPeer()
			first, err := g.sendSessionPrompt(t.Context(), conn, &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", WorkspaceMode: "discuss", Prompt: "first"}, "initial")
			if err != nil {
				t.Fatal(err)
			}
			<-started
			queueTestFollowUps(t, g, conn, sid, first.RunId)
			close(closeTurn)
			g.asyncWG.Wait()
			head := g.orch.ListQueue(sid)[0]
			req := &clefpb.SessionQueueRecoverRequest{SessionId: sid, ItemId: head.Id, ExpectedRunId: first.RunId, ExpectedEpoch: requireSessionSnapshot(t, g, sid).Epoch, Prompt: head.Prompt, Action: action}
			if action != "resume" {
				checkUnknownQueue(t, g, head, req)
			}
			if _, err = requestRecovery(t, g, nil, req); err == nil {
				t.Fatal("untrusted recovery")
			}
			req.ExpectedEpoch++
			if _, err = requestRecovery(t, g, conn, req); err == nil {
				t.Fatal("stale recovery")
			}
			req.ExpectedEpoch--
			if _, err = requestRecovery(t, g, conn, req); err != nil {
				t.Fatal(err)
			}
			g.asyncWG.Wait()
			if _, err = requestRecovery(t, g, conn, req); err == nil {
				t.Fatal("duplicate recovery")
			}
			if action == "dismiss" {
				if len(sent) != 1 || len(g.orch.ListQueue(sid)) != 1 {
					t.Fatal("dismissal delivered a prompt")
				}
				return
			}
			if !slices.Equal(sent, []string{"first", "third", "second"}) || len(g.orch.ListQueue(sid)) != 0 {
				t.Fatalf("recovery sent %v", sent)
			}
		})
	}
}

func checkUnknownQueue(t *testing.T, g *Gateway, head *clefpb.QueuedMessage, req *clefpb.SessionQueueRecoverRequest) {
	t.Helper()
	if err := g.setSteerPending(head, true); err != nil {
		t.Fatal(err)
	}
	check := proto.CloneOf(req)
	check.Action = "reconcile"
	if s, err := requestRecovery(t, g, recoveryPeer(), check); err != nil || s != "unknown" {
		t.Fatalf("reconcile: %s %v", s, err)
	}
}

func reopenRecoveryGateway(t *testing.T, previous *Gateway) *Gateway {
	t.Helper()
	if err := previous.Close(); err != nil {
		t.Fatal(err)
	}
	cfg := previous.cfg
	sessions, err := sessionlog.Open(cfg.SolirHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: cfg.SolirHome, UserHome: cfg.UserHome, Trust: cfg.Trust, Policy: cfg.Policy,
		Bus: bus.NewEventBus(64), Sessions: sessions,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Error(err)
		}
	})
	return gw
}

func TestQueueReconcileRecordedSteerAfterRestart(t *testing.T) {
	g, sid := relayThread(t)
	_, err := g.mutateSessionQueue(&clefpb.SessionQueueUpsertRequest{
		SessionId: sid, ItemId: "mid", Prompt: "manual steer", Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE,
		FollowUp: &clefpb.FollowUpContext{ToolId: "claude", WorkspaceMode: "discuss", RunId: "original"},
	})
	if err != nil {
		t.Fatal(err)
	}
	item := g.orch.ListQueue(sid)[0]
	if err := g.setSteerPending(item, true); err != nil {
		t.Fatal(err)
	}
	_, _, err = g.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: sid, Type: "chat.steer", BlockID: "blk-steer-" + item.Id, BlockKind: sessionlog.BlockText, IdempotencyKey: "queue-" + item.Id,
		Payload: map[string]string{"content": item.Prompt, "role": "user", "turnId": "original", "cli": "claude"},
	})
	if err != nil {
		t.Fatal(err)
	}
	restored := reopenRecoveryGateway(t, g)
	restored.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		t.Error("redelivered recorded message")
		return parsedCLIOutput{}, errors.New("unexpected turn")
	}
	in := &clefpb.SessionQueueRecoverRequest{SessionId: sid, ItemId: item.Id, ExpectedEpoch: requireSessionSnapshot(t, restored, sid).Epoch, ExpectedRunId: "original", Prompt: item.Prompt, Action: "retry"}
	status, err := requestRecovery(t, restored, recoveryPeer(), in)
	restored.asyncWG.Wait()
	if err != nil || status != "delivered" || len(restored.orch.ListQueue(sid)) != 0 {
		t.Fatalf("recovery: %q %v", status, err)
	}
}
