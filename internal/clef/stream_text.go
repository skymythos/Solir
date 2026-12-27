package clef

import (
	"fmt"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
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
		startedBlk = &clefpb.StreamBlock{
			Id:        id,
			SessionId: b.sessionID,
			Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
			Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT,
			ToolId:    b.toolID,
			Streaming: true,
			Meta: &clefpb.StreamBlockMeta{
				TurnId: b.runID,
				Phase:  b.activeText.phase,
				Model:  b.activeText.model,
			},
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
		}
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
		id := fmt.Sprintf("blk-think-%s-%s", b.runID, sanitizeCodexBlockSuffix(ev.BlockID, seq))
		b.activeThink = &activeThinkingStream{
			blockID:   id,
			itemKey:   itemKey,
			model:     fallbackStr(ev.Model, b.fallbackModel),
			startedAt: time.Now(),
		}
		startedBlk = &clefpb.StreamBlock{
			Id:        id,
			SessionId: b.sessionID,
			Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
			Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING,
			ToolId:    b.toolID,
			Title:     defaultReasoningTitle,
			Streaming: true,
			Meta: &clefpb.StreamBlockMeta{
				TurnId: b.runID,
				Model:  b.activeThink.model,
			},
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
		}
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
	blk := &clefpb.StreamBlock{
		Id:        think.blockID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING,
		ToolId:    b.toolID,
		Title:     defaultReasoningTitle,
		Content:   content,
		Streaming: false,
		Collapsed: true,
		Meta: &clefpb.StreamBlockMeta{
			TurnId:     b.runID,
			DurationMs: durationMs,
			Model:      think.model,
		},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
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
	blk := &clefpb.StreamBlock{
		Id:        text.blockID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT,
		ToolId:    b.toolID,
		Content:   prose,
		Streaming: false,
		Meta: &clefpb.StreamBlockMeta{
			TurnId: b.runID,
			Phase:  phase,
			Model:  text.model,
		},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishCompletedItem(blk, sessionlog.BlockText, b.toolID, strings.TrimSpace(prose) != "" || len(extracted.Surfaces) == 0)
	if len(extracted.Surfaces) > 0 {
		b.gw.emitA2uiSurfaceBlocks(b.sessionID, b.runID, b.toolID, extracted.Surfaces)
	}
}
