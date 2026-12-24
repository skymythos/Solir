package clef

import (
	"context"
	"fmt"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
	"testing"
)

func TestSessionNotesAndFeedback(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	sid := f.thread.Id
	count := 0
	notes := func(in *clefpb.SessionNotesRequest, allowed bool) *clefpb.SessionNotes {
		t.Helper()
		count++
		in.SessionId = sid
		in.ExpectedEpoch = g.sessionSnapshot(sid).Epoch
		reply := callKeyedRPC(t, f.client, fmt.Sprintf("notes-%d", count), "", clefpb.ClefOp_CLEF_OP_SESSION_NOTES, in)
		if reply.Ok != allowed {
			t.Fatalf("%s (%d): %v", in.Action, count, reply.Error)
		}
		var result clefpb.SessionNotes
		if allowed && proto.Unmarshal(reply.Payload, &result) != nil {
			t.Fatal("missing session notes")
		}
		return &result
	}
	initial := notes(&clefpb.SessionNotesRequest{Action: "read"}, true)
	if initial.Configured || initial.Started || initial.Version == "" {
		t.Fatalf("unexpected defaults: %v", initial)
	}
	next := notes(&clefpb.SessionNotesRequest{Action: "memory", ExpectedVersion: initial.Version, UseMemories: true, GenerateMemories: true}, true)
	if !next.UseMemories || !next.GenerateMemories || !next.Deferred {
		t.Fatalf("expected next-turn mode: %v", next)
	}
	notes(&clefpb.SessionNotesRequest{Action: "memory", ExpectedVersion: initial.Version}, false)
	prefs, err := g.turnMemory(&clefpb.SendPromptRequest{SessionId: sid, ToolId: "codex"})
	if err != nil || prefs == nil || !prefs.Use || !prefs.Generate {
		t.Fatalf("settings missing: %v %v", prefs, err)
	}
	if handed, err := g.turnMemory(&clefpb.SendPromptRequest{SessionId: sid, ToolId: "codex", HandoffConfirmed: true}); err != nil || handed != nil {
		t.Fatal("memory settings followed handoff")
	}
	g.toolExecHook = func(_ context.Context, _ *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "reply"}, nil
	}
	f.conversationTurn(t, "question")
	notes(&clefpb.SessionNotesRequest{Action: "memory", ExpectedVersion: next.Version}, false)
	locked := notes(&clefpb.SessionNotesRequest{Action: "memory", ExpectedVersion: next.Version, UseMemories: true}, true)
	if locked.GenerateMemories || !locked.UseMemories || !locked.Started {
		t.Fatal("incorrect locked setting")
	}
	events, _, err := g.cfg.Sessions.Page(sid, 0, 0, 2)
	if err != nil || len(events) != 2 {
		t.Fatalf("page error: %v", err)
	}
	rate := &clefpb.SessionNotesRequest{Action: "rate", ExpectedVersion: locked.Version, BlockId: events[0].BlockID, EventSeq: events[0].Seq, Rating: "down", Detail: "  Missing detail  "}
	notes(rate, false)
	rate.BlockId, rate.EventSeq = events[1].BlockID, events[1].Seq
	feedback := notes(rate, true)
	if len(feedback.Feedback) != 1 || feedback.Feedback[0].Detail != "Missing detail" {
		t.Fatalf("missing feedback: %v", feedback)
	}
	notes(rate, false)
	rate.Rating, rate.ExpectedVersion = "", feedback.Version
	if got := notes(rate, true); len(got.Feedback) != 0 || !got.UseMemories {
		t.Fatalf("failed to clear only feedback: %v", got)
	}
}
