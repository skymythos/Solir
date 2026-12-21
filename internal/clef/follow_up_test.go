package clef

import (
	"context"
	"errors"
	"slices"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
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
