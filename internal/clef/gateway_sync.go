package clef

import (
	"context"
	"log/slog"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func (g *Gateway) publishSync(topic clefpb.SyncTopic, op clefpb.SyncDeltaOp, sessionID string, msg proto.Message) {
	g.maybeDeliverIMSessionBlock(topic, op, sessionID, msg)
	if g.cfg.Bus == nil {
		return
	}
	scrubbed := g.scrubber.ScrubProto(msg)
	raw, err := proto.Marshal(scrubbed)
	if err != nil {
		return
	}
	g.cfg.Bus.PublishProtoSync(int32(topic), int32(op), sessionID, raw)
}

func (g *Gateway) forwardBusEvents(ctx context.Context, conn *peerConn) {
	if g.cfg.Bus == nil {
		return
	}
	ch, unsub := g.cfg.Bus.Subscribe()
	defer unsub()
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-ch:
			if len(ev.RawProto) == 0 {
				continue
			}
			delta := eventDelta(ev)
			g.trySendProto(conn, bus.FrameKindSyncDelta, delta)
		}
	}
}

func eventDelta(ev bus.BusEvent) *clefpb.SyncDelta {
	return &clefpb.SyncDelta{
		Topic:           clefpb.SyncTopic(ev.Topic),
		Epoch:           ev.Epoch,
		Seq:             ev.Seq,
		Op:              clefpb.SyncDeltaOp(ev.DeltaOp),
		SessionId:       ev.SessionID,
		Payload:         ev.RawProto,
		TimestampUnixMs: ev.Timestamp.UnixMilli(),
	}
}

func (g *Gateway) handleSyncHello(conn *peerConn, hello *clefpb.SyncHello) {
	if hello.GetDevicePublicKeyHex() != "" && g.cfg.Trust != nil {
		if err := g.cfg.Trust.RegisterTrustedDeviceKey(hello.GetDevicePublicKeyHex(), hello.GetClientPlatform()); err != nil {
			slog.Debug("sync hello key registration skipped", "err", err)
		}
	}
	if g.cfg.Bus == nil {
		return
	}
	for _, cursor := range hello.GetCursors() {
		g.syncCursor(conn, cursor)
	}
}

func (g *Gateway) syncCursor(conn *peerConn, cursor *clefpb.SyncCursor) {
	topic := cursor.GetTopic()
	replayed, ok := g.cfg.Bus.ReplayTopicSince(int32(topic), cursor.GetEpoch(), cursor.GetLastSeq())
	if ok {
		lastSeq := cursor.GetLastSeq()
		sent := 0
		for _, ev := range replayed {
			if len(ev.RawProto) == 0 {
				continue
			}
			g.trySendProto(conn, bus.FrameKindSyncDelta, eventDelta(ev))
			if ev.Seq > lastSeq {
				lastSeq = ev.Seq
			}
			sent++
		}
		g.sendReplayComplete(conn, topic, g.cfg.Bus.PublicationEpoch(), lastSeq, sent)
		return
	}
	snap, err := g.buildBootstrap()
	if err != nil {
		return
	}
	raw, mErr := proto.Marshal(g.scrubber.ScrubProto(snap))
	if mErr != nil {
		return
	}
	g.trySendProto(conn, bus.FrameKindSyncSnapshot, &clefpb.SyncSnapshot{
		Topic:   topic,
		Epoch:   g.cfg.Bus.PublicationEpoch(),
		Seq:     g.cfg.Bus.LatestTopicSeq(int32(topic)),
		Payload: raw,
	})
	if topic == clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION {
		g.replayPersistedSubagentsToConn(conn)
	}
}

func (g *Gateway) sendReplayComplete(conn *peerConn, topic clefpb.SyncTopic, epoch, lastSeq int64, count int) {
	payload, err := proto.Marshal(&clefpb.ReplayCompletePayload{
		Topic:         topic,
		Epoch:         epoch,
		LastSeq:       lastSeq,
		ReplayedCount: clampInt32(count),
	})
	if err != nil {
		return
	}
	g.trySendProto(conn, bus.FrameKindSyncDelta, &clefpb.SyncDelta{
		Topic:           topic,
		Epoch:           epoch,
		Seq:             lastSeq,
		Op:              clefpb.SyncDeltaOp_SYNC_DELTA_OP_REPLAY_COMPLETE,
		Payload:         payload,
		TimestampUnixMs: time.Now().UTC().UnixMilli(),
	})
}
