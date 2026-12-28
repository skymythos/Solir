package clef

import (
	"context"
	"fmt"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
	"os"
	"path/filepath"
	"testing"
)

func TestRegenerateSelectResponse(t *testing.T) {
	f := newReviewFixture(t)
	g := f.gateway
	sid := f.thread.Id
	calls := 0
	g.toolExecHook = func(_ context.Context, in *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		calls++
		return parsedCLIOutput{Text: fmt.Sprintf("reply %d to %s", calls, in.Prompt)}, nil
	}
	first := f.conversationTurn(t, "original")
	f.conversationTurn(t, "follow up")
	f.write(t, "README.md", "still here")
	before := requireSessionSnapshot(t, g, sid)
	req := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "codex", WorkspaceMode: "read", Prompt: "not original", ReplaceEventSeq: first.UserEventSeq, ReplaceBlockId: "blk-u-" + first.RunId, ExpectedRevision: before.Revision, KeepResponses: true}
	if callKeyedRPC(t, f.client, "invalid", "invalid", clefpb.ClefOp_CLEF_OP_SESSION_REVISE, req).Ok {
		t.Fatal("accepted a different prompt")
	}
	req.Prompt = "original"
	for _, id := range []string{"again", "duplicate"} {
		if res := callKeyedRPC(t, f.client, id, "attempt", clefpb.ClefOp_CLEF_OP_SESSION_REVISE, req); !res.Ok {
			t.Fatalf("regenerate: %v", res.Error)
		}
		g.asyncWG.Wait()
	}
	for step, idx := range []int32{0, 1, 0} {
		events, _, err := g.cfg.Sessions.Page(sid, first.UserEventSeq+1, 0, 1)
		if err != nil || len(events) != 1 {
			t.Fatalf("get variant: %v", err)
		}
		meta := envelopeToStreamBlock(events[0], "codex").Meta
		if meta.ResponseCount != 2 || meta.ResponseIndex == idx {
			t.Fatalf("version position: %v", meta)
		}
		prev := requireSessionSnapshot(t, g, sid)
		selectReq := &clefpb.SelectResponseRequest{SessionId: sid, ExpectedRevision: prev.Revision, PromptId: events[0].BlockID, EventSeq: first.UserEventSeq, ResponseIndex: idx}
		result := callKeyedRPC(t, f.client, fmt.Sprint("switch-", step), "", clefpb.ClefOp_CLEF_OP_SESSION_SELECT_RESPONSE, selectReq)
		var selection clefpb.SelectResponseResult
		if !result.Ok || proto.Unmarshal(result.Payload, &selection) != nil || selection.Session.GetEpoch() != prev.Epoch+1 || selection.PromptId == events[0].BlockID {
			t.Fatalf("switch: %v, %v", result.Error, &selection)
		}
		if callKeyedRPC(t, f.client, fmt.Sprint("stale-", step), "", clefpb.ClefOp_CLEF_OP_SESSION_SELECT_RESPONSE, selectReq).Ok {
			t.Fatal("accepted stale selection")
		}
		updated := selection.Session
		want := 4 - 2*idx
		if updated.EventCount != want || calls != 3 {
			t.Fatalf("unexpected suffix size or execution after switching: %d %d", updated.EventCount, calls)
		}
	}
	data, err := os.ReadFile(filepath.Join(f.thread.WorktreePath, "README.md"))
	if err != nil || string(data) != "still here" {
		t.Fatalf("workspace changed: %v %s", err, data)
	}
}
