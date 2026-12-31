package rejoin

import (
	"slices"
	"strings"
	"sync"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const MaxInlineStreamBytes = 48 * 1024
const maxSnapshotStreams = 64

type visibleText struct {
	start *clefpb.StreamBlock
	body  strings.Builder
}

type Streams struct {
	mu     sync.Mutex
	active map[string]*visibleText
}

func (p *Streams) observe(op clefpb.SyncDeltaOp, sid string, msg proto.Message) {
	switch op {
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED:
		p.start(sid, msg)
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA:
		delta, ok := msg.(*clefpb.ItemDelta)
		if ok && delta.SessionId == sid {
			p.append(sid, delta.BlockId, delta.Delta)
		}
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED:
		block, ok := msg.(*clefpb.StreamBlock)
		if text := p.active[sid]; ok && text != nil && text.start.Id == block.Id {
			delete(p.active, sid)
		}
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED:
		p.finishTurn(sid, msg)
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_REVERTED:
		delete(p.active, sid)
	}
}

func (p *Streams) finishTurn(sid string, msg proto.Message) {
	turn, ok := msg.(*clefpb.TurnEvent)
	if text := p.active[sid]; ok && text != nil && text.start.Meta.GetTurnId() == turn.RunId {
		delete(p.active, sid)
	}
}

func (p *Streams) start(sid string, msg proto.Message) {
	block, ok := msg.(*clefpb.StreamBlock)
	if !ok || sid == "" || block.SessionId != sid || block.Id == "" || !block.Streaming ||
		block.Role != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT ||
		block.Kind != clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT || block.Meta.GetTurnId() == "" {
		return
	}
	if p.active == nil {
		p.active = make(map[string]*visibleText)
	}
	delete(p.active, sid)
	if len(p.active) >= maxSnapshotStreams || proto.Size(block) > MaxInlineStreamBytes {
		return
	}
	p.active[sid] = &visibleText{start: block}
	p.append(sid, block.Id, block.Content)
}

func (p *Streams) append(sid, id, delta string) {
	text := p.active[sid]
	if text == nil || text.start.Id != id {
		return
	}
	if text.body.Len()+len(delta) > MaxInlineStreamBytes {
		delete(p.active, sid)
		return
	}
	text.body.WriteString(delta)
}

func (p *Streams) snapshot() []*clefpb.StreamBlock {
	var blocks []*clefpb.StreamBlock
	for _, text := range p.active {
		block := proto.CloneOf(text.start)
		block.Content = text.body.String()
		blocks = append(blocks, block)
	}
	slices.SortFunc(blocks, func(a, b *clefpb.StreamBlock) int {
		return strings.Compare(a.SessionId, b.SessionId)
	})
	return blocks
}

func (p *Streams) Publish(events *bus.EventBus, topic clefpb.SyncTopic, op clefpb.SyncDeltaOp, sid string, scrubbed proto.Message) {
	raw, err := proto.Marshal(scrubbed)
	if err != nil {
		return
	}
	if topic == clefpb.SyncTopic_SYNC_TOPIC_SESSIONS {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.observe(op, sid, scrubbed)
	}
	events.PublishProtoSync(int32(topic), int32(op), sid, raw)
}

func (p *Streams) Snapshot(events *bus.EventBus, withStreams bool) (int64, map[int32]int64, []*clefpb.StreamBlock) {
	var blocks []*clefpb.StreamBlock
	if withStreams {
		p.mu.Lock()
		defer p.mu.Unlock()
		blocks = p.snapshot()
	}
	return events.PublicationEpoch(), events.TopicSeqSnapshot(), blocks
}
