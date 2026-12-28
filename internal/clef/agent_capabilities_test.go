package clef

import (
	"context"
	"errors"
	"testing"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func TestAgentCapabilityCatalog(t *testing.T) {
	r := adapters.NewRouter(nil)
	t.Cleanup(func() {
		if err := r.Close(); err != nil {
			t.Error(err)
		}
	})
	g := &Gateway{adapters: r}
	catalog := g.buildBootstrapCLIs(nil)
	count := 0
	for _, entry := range catalog {
		wire, err := proto.Marshal(entry)
		if err != nil {
			t.Fatal(err)
		}
		var decoded clefpb.CliRuntimeInfo
		if err := proto.Unmarshal(wire, &decoded); err != nil {
			t.Fatal(err)
		}
		if !proto.Equal(decoded.Capabilities, projection.AgentCapabilities(r.Capabilities(entry.Id))) {
			t.Fatalf("mismatched capabilities for %s", entry.Id)
		}
		want := clefpb.CapabilityMode_CAPABILITY_MODE_UNSUPPORTED
		if entry.Id == "codex" || entry.Id == "claude" {
			want = clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE
		}
		if decoded.Capabilities.PromptPrediction != want {
			t.Errorf("%s prediction mode %v", entry.Id, decoded.Capabilities.PromptPrediction)
		}
		if decoded.Capabilities.Interrupt == clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE {
			count++
		}
		if decoded.Capabilities.Streaming != clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE {
			t.Fatalf("%s missing structured streaming", entry.Id)
		}
		if (decoded.Capabilities.Memory == clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE) != (entry.Id == "codex") {
			t.Fatalf("memory leaked to %s", entry.Id)
		}
	}
	if count != len(tools.DefaultRegistrySpecs()) || count != len(catalog) {
		t.Fatalf("got %d structured runtimes", count)
	}
}

type compactTestAdapter struct {
	*stubCodexStreamAdapter
	result error
	calls  int
}

func (*compactTestAdapter) HasThread(sid string) bool                     { return sid == "compact-live" }
func (a *compactTestAdapter) CompactThread(context.Context, string) error { a.calls++; return a.result }

func TestAgentCapabilityCompactReceipts(t *testing.T) {
	g := newPluginIMTestGateway(t, t.TempDir(), t.TempDir())
	t.Cleanup(func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	})
	const sid = "compact-live"
	a := &compactTestAdapter{stubCodexStreamAdapter: newStubCodexStreamAdapter(), result: errors.New("worker rejected compaction")}
	installTestAdapter(t, g, a)
	g.stateMu.Lock()
	g.sessionsMeta[sid] = &clefpb.Session{Id: sid, ToolId: "codex"}
	g.stateMu.Unlock()
	if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, CLI: "codex", Type: "chat.prompt", BlockID: "blk-u-first", BlockKind: sessionlog.BlockText, Payload: map[string]any{"role": "user", "content": "prior question"}}); err != nil {
		t.Fatal(err)
	}
	before := requireSessionSnapshot(t, g, sid)
	if !before.CompactReady {
		t.Fatal("bound session is unavailable")
	}
	call := func(tool, revision string) (proto.Message, error) {
		return invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_SESSION_COMPACT, &clefpb.CompactSessionRequest{SessionId: sid, ExpectedToolId: tool, ExpectedRevision: revision})
	}
	if _, err := call("claude", before.Revision); err == nil || a.calls != 0 {
		t.Fatal("wrong runtime reached worker")
	}
	if _, err := call("codex", "stale"); err == nil || a.calls != 0 {
		t.Fatal("stale compact reached worker")
	}
	if _, err := call("codex", before.Revision); err == nil || a.calls != 1 {
		t.Fatalf("worker rejection lost: %v", err)
	}
	a.result = nil
	reply, err := call("codex", before.Revision)
	if err != nil || reply.(*clefpb.TurnEvent).Status != "compaction_started" || a.calls != 2 {
		t.Fatalf("unexpected compact receipt: %v, %v", reply, err)
	}
	if requireSessionSnapshot(t, g, sid).LastSeq != before.LastSeq {
		t.Fatal("start or failure wrote a synthetic completion")
	}
}

func TestAgentCapabilityImageDelivery(t *testing.T) {
	var staged stagedAttachments
	staged.addLocalPath("report.txt")
	if staged.localImage || staged.unsupportedImage {
		t.Fatal("ordinary file caused image warning")
	}
	staged.addLocalPath("diagram.PNG")
	if !staged.localImage || len(staged.images) != 0 {
		t.Fatal("a path was treated as uploaded image content")
	}
	staged.addImage([]byte("\x89PNG\r\n\x1a\n"))
	if len(staged.images) != 1 || staged.images[0].MIME != "image/png" {
		t.Fatal("missing verified image content")
	}
	staged.addLocalPath("diagram.heic")
	if !staged.unsupportedImage {
		t.Fatal("unsupported image type has no warning")
	}
}
