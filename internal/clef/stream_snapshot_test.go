package clef

import (
	"bytes"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
)

const snapshotSessions = clefpb.SyncTopic_SYNC_TOPIC_SESSIONS

func snapshotSource() projection.BlockSource {
	return projection.BlockSource{SessionID: "session-a", RunID: "run-a", ID: "block-a", ToolID: "codex"}
}

func publishFragment(g *Gateway, source projection.BlockSource, value string) {
	g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, source.SessionID,
		&clefpb.ItemDelta{SessionId: source.SessionID, BlockId: source.ID, Delta: value})
}

func TestStreamSnapshotJoinsOnlyMatchingTextAtCursor(t *testing.T) {
	env := newTestGatewayEnv(t, t.TempDir(), t.TempDir())
	g := env.gw
	src := snapshotSource()
	g.scrubber.SetSecrets([]string{"private-test-value"})
	g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, src.SessionID, src.Text("prefix ", "final_answer", "model", true))
	publishFragment(g, src, "private-test-value")
	other := src
	other.ID = "thinking"
	g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, src.SessionID, other.Thinking("", "model", 0, true))
	publishFragment(g, other, "not visible text")
	g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, src.SessionID, other.Thinking("done", "model", 0, false))
	var out bytes.Buffer
	local := &peerConn{peer: PeerContext{Transport: "unix-socket", DevicePubKeyHex: "local-key"}, writer: &out}
	start, err := g.bootstrapForPeer(local, snapshotSessions)
	if err != nil || len(start.GetInitialBlocks()) != 1 || start.InitialBlocks[0].Content != "prefix [REDACTED]" {
		t.Fatalf("missing safe open text: %v, %v", start.GetInitialBlocks(), err)
	}
	for _, tc := range []struct {
		peer  *peerConn
		topic clefpb.SyncTopic
	}{
		{local, clefpb.SyncTopic_SYNC_TOPIC_APPROVALS},
		{&peerConn{peer: PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: "key"}}, snapshotSessions},
		{&peerConn{peer: PeerContext{Transport: "unix-socket"}}, snapshotSessions},
	} {
		boot, err := g.bootstrapForPeer(tc.peer, tc.topic)
		if err != nil || len(boot.GetInitialBlocks()) != 0 {
			t.Fatalf("unrelated bootstrap included live text: %v", err)
		}
	}
	for range 70 {
		publishFragment(g, src, "x")
	}
	g.syncCursor(local, &clefpb.SyncCursor{Topic: snapshotSessions, Epoch: start.DaemonEpoch, LastSeq: start.TopicSeqs[int32(snapshotSessions)]})
	kind, raw, err := bus.DecodeFrame(&out)
	if err != nil || kind != bus.FrameKindSyncSnapshot {
		t.Fatalf("missing snapshot on ring gap: %v", err)
	}
	var snap clefpb.SyncSnapshot
	var boot clefpb.BootstrapResponse
	if err := proto.Unmarshal(raw, &snap); err != nil {
		t.Fatal(err)
	}
	if err := proto.Unmarshal(snap.Payload, &boot); err != nil {
		t.Fatal(err)
	}
	if snap.Seq != boot.TopicSeqs[int32(snapshotSessions)] || len(boot.InitialBlocks) != 1 || boot.InitialBlocks[0].Content != start.InitialBlocks[0].Content+strings.Repeat("x", 70) {
		t.Fatal("snapshot and cursor diverged")
	}
	publishFragment(g, src, "next")
	replay, ok := env.eb.ReplayTopicSince(int32(snapshotSessions), snap.Epoch, snap.Seq)
	if !ok || len(replay) != 1 || replay[0].Seq != snap.Seq+1 {
		t.Fatalf("replayed %d deltas", len(replay))
	}
	g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, src.SessionID, src.Text("done", "", "", false))
	_, _, _, remaining := g.snapshotBootstrapRuntime(true)
	if len(remaining) != 0 {
		t.Fatal("completed block survived in live snapshot")
	}
}

func TestStreamSnapshotPublicationIsAtomic(t *testing.T) {
	g := newTestGatewayEnv(t, t.TempDir(), t.TempDir()).gw
	src := snapshotSource()
	g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, src.SessionID, src.Text("", "", "", true))
	_, _, initial, _ := g.snapshotBootstrapRuntime(true)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range 500 {
			publishFragment(g, src, "x")
		}
	}()
	for range 500 {
		_, _, seq, blocks := g.snapshotBootstrapRuntime(true)
		if len(blocks) != 1 || int64(len(blocks[0].Content)) != seq[int32(snapshotSessions)]-initial[int32(snapshotSessions)] {
			<-done
			t.Fatal("cursor acknowledged a different prefix")
		}
	}
	<-done
}

func TestStreamSnapshotBoundAndRetirement(t *testing.T) {
	g := newTestGatewayEnv(t, t.TempDir(), t.TempDir()).gw
	src := snapshotSource()
	for _, end := range []string{"overflow", "terminal", "revert"} {
		g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, src.SessionID, src.Text("initial", "", "", true))
		switch end {
		case "overflow":
			publishFragment(g, src, strings.Repeat("x", maxInlineStreamBytes))
		case "terminal":
			g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, src.SessionID, &clefpb.TurnEvent{RunId: src.RunID})
		case "revert":
			g.publishSync(snapshotSessions, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_REVERTED, src.SessionID, &clefpb.SessionRevertedPayload{SessionId: src.SessionID})
		}
		publishFragment(g, src, "late")
		_, _, _, blocks := g.snapshotBootstrapRuntime(true)
		if len(blocks) != 0 {
			t.Fatalf("resurrected text after %s", end)
		}
	}
}
