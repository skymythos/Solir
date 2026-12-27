package clef

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (b *structuredStreamBridge) emitToolStarted(ev adapters.CanonicalEvent) {
	b.finalizeActiveThinking()
	b.finalizeActiveText(false)

	b.mu.Lock()
	seq := b.nextSeqLocked()
	itemKey := fallbackStr(ev.BlockID, fmt.Sprintf("tool-%d", seq))
	if existing, ok := b.tools[itemKey]; ok && !existing.completed {
		b.mu.Unlock()
		return
	}
	blockID := fmt.Sprintf("blk-tool-%s-%s", b.runID, sanitizeCodexBlockSuffix(ev.BlockID, seq))
	title := fallbackStr(ev.Title, "tool")
	initialContent := clampInlineStreamText(ev.Text)
	entry := &activeToolStream{
		blockID:   blockID,
		itemKey:   itemKey,
		title:     title,
		toolKind:  ev.ToolKind,
		command:   ev.Command,
		cwd:       ev.Cwd,
		filePath:  ev.FilePath,
		startedAt: time.Now(),
	}
	if initialContent != "" {
		entry.buf.WriteString(initialContent)
	}
	b.tools[itemKey] = entry
	b.mu.Unlock()

	blk := &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL,
		ToolId:    b.toolID,
		Title:     title,
		Content:   initialContent,
		Streaming: true,
		Meta: &clefpb.StreamBlockMeta{
			TurnId:     b.runID,
			Command:    ev.Command,
			Cwd:        ev.Cwd,
			FilePath:   ev.FilePath,
			ToolKind:   ev.ToolKind,
			ToolStatus: fallbackStr(ev.ToolStatus, "running"),
			IsError:    ev.IsError,
			Model:      fallbackStr(ev.Model, b.fallbackModel),
		},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, b.sessionID, blk)
	matchTarget := fallbackStr(ev.ToolKind, fallbackStr(title, b.toolID))
	b.gw.dispatchHook(b.ctx, b.projectID, b.sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE, matchTarget, map[string]any{
		"blockId":  blockID,
		"title":    title,
		"toolKind": ev.ToolKind,
		"command":  ev.Command,
		"filePath": ev.FilePath,
		"cwd":      ev.Cwd,
		"toolId":   b.toolID,
	})
}

func (b *structuredStreamBridge) emitToolDelta(ev adapters.CanonicalEvent) {
	if ev.Text == "" || strings.TrimSpace(ev.BlockID) == "" {
		return
	}
	var blockID string
	var delta string
	b.mu.Lock()
	entry := b.tools[ev.BlockID]
	if entry != nil && !entry.completed && !entry.truncated {
		blockID = entry.blockID
		remaining := maxInlineStreamBytes - entry.buf.Len()
		if remaining <= len(inlineTruncationNotice) {
			entry.truncated = true
			delta = inlineTruncationNotice
			entry.buf.WriteString(delta)
		} else {
			delta = truncateUTF8Bytes(ev.Text, remaining-len(inlineTruncationNotice))
			entry.buf.WriteString(delta)
		}
	}
	b.mu.Unlock()

	b.publishDelta(blockID, delta)
}

func (b *structuredStreamBridge) emitToolCompleted(ev adapters.CanonicalEvent) {
	b.finalizeActiveThinking()
	b.finalizeActiveText(false)

	b.mu.Lock()
	entry := b.tools[ev.BlockID]
	var blockID string
	var fallbackContent string
	var fallbackDuration int64
	if entry != nil {
		entry.completed = true
		blockID = entry.blockID
		fallbackContent = entry.buf.String()
		fallbackDuration = max(time.Since(entry.startedAt).Milliseconds(), 1)
	} else {
		seq := b.nextSeqLocked()
		blockID = fmt.Sprintf("blk-tool-%s-%s", b.runID, sanitizeCodexBlockSuffix(ev.BlockID, seq))
	}
	b.mu.Unlock()

	content := ev.Text
	if content == "" {
		content = fallbackContent
	}
	content = clampInlineStreamText(content)
	durationMs := ev.DurationMs
	if durationMs <= 0 {
		durationMs = fallbackDuration
	}
	meta := &clefpb.StreamBlockMeta{
		TurnId:      b.runID,
		Command:     ev.Command,
		Cwd:         ev.Cwd,
		FilePath:    ev.FilePath,
		ToolKind:    ev.ToolKind,
		ToolStatus:  fallbackStr(ev.ToolStatus, "completed"),
		ExitCode:    ev.ExitCode,
		HasExitCode: ev.HasExitCode,
		DurationMs:  durationMs,
		IsError:     ev.IsError,
		Model:       fallbackStr(ev.Model, b.fallbackModel),
	}
	blk := &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL,
		ToolId:    b.toolID,
		Title:     fallbackStr(ev.Title, "tool"),
		Content:   content,
		Streaming: false,
		Meta:      meta,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.attachToolOutput(meta, ev)
	b.gw.publishCompletedItem(blk, sessionlog.BlockToolCall, b.toolID, true)
	matchTarget := fallbackStr(ev.ToolKind, fallbackStr(blk.GetTitle(), b.toolID))
	b.gw.dispatchHook(context.WithoutCancel(b.ctx), b.projectID, b.sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_TOOL_USE, matchTarget, map[string]any{
		"blockId":    blockID,
		"title":      blk.GetTitle(),
		"toolKind":   ev.ToolKind,
		"command":    ev.Command,
		"filePath":   ev.FilePath,
		"toolStatus": meta.GetToolStatus(),
		"exitCode":   ev.ExitCode,
		"isError":    ev.IsError,
		"durationMs": durationMs,
		"toolId":     b.toolID,
	})
}

func (b *structuredStreamBridge) finalizeOpenTools() {
	b.mu.Lock()
	pending := make([]*activeToolStream, 0, len(b.tools))
	for _, entry := range b.tools {
		if !entry.completed {
			entry.completed = true
			pending = append(pending, entry)
		}
	}
	b.mu.Unlock()

	for _, entry := range pending {
		blk := &clefpb.StreamBlock{
			Id:        entry.blockID,
			SessionId: b.sessionID,
			Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
			Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL,
			ToolId:    b.toolID,
			Title:     entry.title,
			Content:   clampInlineStreamText(entry.buf.String()),
			Streaming: false,
			Meta: &clefpb.StreamBlockMeta{
				TurnId:     b.runID,
				Command:    entry.command,
				Cwd:        entry.cwd,
				FilePath:   entry.filePath,
				ToolKind:   entry.toolKind,
				ToolStatus: "completed",
				DurationMs: max(time.Since(entry.startedAt).Milliseconds(), 1),
			},
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
		}
		b.gw.publishCompletedItem(blk, sessionlog.BlockToolCall, b.toolID, true)
	}
}

func clampInlineStreamText(s string) string {
	if len(s) <= maxInlineStreamBytes {
		return s
	}
	limit := maxInlineStreamBytes - len(inlineTruncationNotice)
	return truncateUTF8Bytes(s, limit) + inlineTruncationNotice
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if maxBytes <= 0 {
		return ""
	}
	if len(s) <= maxBytes {
		return s
	}
	n := maxBytes
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func (b *structuredStreamBridge) attachToolOutput(meta *clefpb.StreamBlockMeta, ev adapters.CanonicalEvent) {
	if (ev.ToolKind != "image_generation" && ev.ToolKind != "mcp_app") || ev.IsError || len(ev.ToolAttachment) == 0 {
		return
	}
	if b.gw.cfg.Sessions == nil {
		meta.IsError = true
		meta.ToolStatus = "unavailable"
		return
	}
	_, uri, err := b.gw.cfg.Sessions.StoreAttachment(b.sessionID, ev.ToolAttachment)
	if err != nil {
		meta.IsError = true
		meta.ToolStatus = "unavailable"
		return
	}
	meta.AttachmentUri = uri
}

func (g *Gateway) publishImageFallback(sid, runID, toolID string) {
	g.publishCompletedItem(&clefpb.StreamBlock{
		Id: "blk-image-path-" + runID, SessionId: sid, ToolId: toolID,
		Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM, Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE,
		Content:   "One or more images are provided as file paths only. The agent may not be able to read them.",
		Meta:      &clefpb.StreamBlockMeta{TurnId: runID, ToolKind: "image_path_only"},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}, sessionlog.BlockNotice, toolID, true)
}
