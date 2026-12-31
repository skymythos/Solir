package clef

import (
	"fmt"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (b *structuredStreamBridge) emitTextDelta(ev adapters.CanonicalEvent) {
	if ev.Text == "" {
		return
	}
	b.finalizeActiveThinking()
	itemKey := fallbackStr(ev.BlockID, "default")

	var toFinalize *activeTextStream
	var startedBlk *clefpb.StreamBlock
	var blockID string

	b.mu.Lock()
	if b.activeText != nil && b.activeText.itemKey != itemKey {
		toFinalize = b.activeText
		b.activeText = nil
	}
	if b.activeText == nil {
		seq := b.nextSeqLocked()
		id := b.mainBlockID
		if b.streamedText {
			id = fmt.Sprintf("%s-part-%d", b.mainBlockID, seq)
		}
		b.activeText = &activeTextStream{
			blockID: id,
			itemKey: itemKey,
			phase:   strings.TrimSpace(ev.Phase),
			model:   fallbackStr(ev.Model, b.fallbackModel),
		}
		startedBlk = b.blockSource(id).Text("", b.activeText.phase, b.activeText.model, true)
	}
	if ev.Phase != "" && b.activeText.phase == "" {
		b.activeText.phase = strings.TrimSpace(ev.Phase)
	}
	b.activeText.buf.WriteString(ev.Text)
	delta := turnGoal(b.ctx).visibleDelta(b.activeText, ev.Text)
	b.streamedText = true
	blockID = b.activeText.blockID
	b.mu.Unlock()

	if toFinalize != nil {
		b.completeTextStream(toFinalize, false)
	}
	if startedBlk != nil {
		b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, b.sessionID, startedBlk)
	}
	b.publishDelta(blockID, delta)
}

func (b *structuredStreamBridge) emitThinkingDelta(ev adapters.CanonicalEvent) {
	if ev.Text == "" {
		return
	}
	b.finalizeActiveText(false)
	itemKey := fallbackStr(ev.BlockID, "default")

	var toFinalize *activeThinkingStream
	var startedBlk *clefpb.StreamBlock
	var blockID string
	var delta string

	b.mu.Lock()
	if b.activeThink != nil && b.activeThink.itemKey != itemKey {
		toFinalize = b.activeThink
		b.activeThink = nil
	}
	if b.activeThink == nil {
		seq := b.nextSeqLocked()
		id := fmt.Sprintf("blk-think-%s-%s", b.runID, projection.BlockSuffix(ev.BlockID, seq))
		b.activeThink = &activeThinkingStream{
			blockID:   id,
			itemKey:   itemKey,
			model:     fallbackStr(ev.Model, b.fallbackModel),
			startedAt: time.Now(),
		}
		startedBlk = b.blockSource(id).Thinking("", b.activeThink.model, 0, true)
	}
	remaining := maxInlineStreamBytes - b.activeThink.buf.Len()
	if remaining > 0 {
		delta = truncateUTF8Bytes(ev.Text, remaining)
		b.activeThink.buf.WriteString(delta)
	}
	blockID = b.activeThink.blockID
	b.mu.Unlock()

	if toFinalize != nil {
		b.completeThinkingStream(toFinalize)
	}
	if startedBlk != nil {
		b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, b.sessionID, startedBlk)
	}
	b.publishDelta(blockID, delta)
}

func (b *structuredStreamBridge) finalizeActiveThinking() {
	b.mu.Lock()
	think := b.activeThink
	b.activeThink = nil
	b.mu.Unlock()
	if think == nil {
		return
	}
	b.completeThinkingStream(think)
}

func (b *structuredStreamBridge) completeThinkingStream(think *activeThinkingStream) {
	content := clampInlineStreamText(think.buf.String())
	durationMs := max(time.Since(think.startedAt).Milliseconds(), 1)
	blk := b.blockSource(think.blockID).Thinking(content, think.model, durationMs, false)
	b.gw.publishCompletedItem(blk, sessionlog.BlockThinking, b.toolID, true)
}

func (b *structuredStreamBridge) finalizeActiveText(isFinal bool) {
	b.mu.Lock()
	text := b.activeText
	b.activeText = nil
	b.mu.Unlock()
	if text == nil {
		return
	}
	b.completeTextStream(text, isFinal)
}

func (b *structuredStreamBridge) completeTextStream(text *activeTextStream, isFinal bool) {
	rawContent := turnGoal(b.ctx).visibleText(b.gw.scrubber.ScrubString(text.buf.String()))
	extracted := a2ui.Extract(rawContent)
	prose := clampInlineStreamText(extracted.Prose)
	phase := text.phase
	if phase == "" && isFinal {
		phase = defaultFinalAnswerPhase
	}
	blk := b.blockSource(text.blockID).Text(prose, phase, text.model, false)
	b.gw.publishCompletedItem(blk, sessionlog.BlockText, b.toolID, strings.TrimSpace(prose) != "" || len(extracted.Surfaces) == 0)
	if len(extracted.Surfaces) > 0 {
		b.gw.emitA2uiSurfaceBlocks(b.sessionID, b.runID, b.toolID, extracted.Surfaces)
	}
}
