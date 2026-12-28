package clef

import (
	"context"
	"fmt"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (b *structuredStreamBridge) emitDiff(ev adapters.CanonicalEvent) {
	if strings.TrimSpace(ev.Text) == "" && strings.TrimSpace(ev.FilePath) == "" {
		return
	}
	b.finalizeActiveThinking()
	b.finalizeActiveText(false)

	b.mu.Lock()
	if ev.Title == "turn_diff" && b.emittedFileDiff {
		b.mu.Unlock()
		return
	}
	var blockID string
	if ev.BlockID != "" {
		if entry, ok := b.tools[ev.BlockID]; ok {
			entry.completed = true
			blockID = entry.blockID
		}
	}
	if blockID == "" {
		if ev.BlockID != "" {
			seq := b.nextSeqLocked()
			blockID = fmt.Sprintf("blk-diff-%s-%s", b.runID, sanitizeCodexBlockSuffix(ev.BlockID, seq))
		} else {
			blockID = "blk-diff-" + b.runID
		}
	}
	if ev.FilePath != "" && ev.Title != "turn_diff" {
		b.emittedFileDiff = true
	}
	b.mu.Unlock()

	blk := b.blockSource(blockID).Diff(ev, clampInlineStreamText(ev.Text))
	b.gw.publishCompletedItem(blk, sessionlog.BlockDiff, b.toolID, true)
}

func (b *structuredStreamBridge) emitPlan(ev adapters.CanonicalEvent) {
	plan := projection.Plan(b.sessionID, ev, time.Now())
	if plan == nil {
		return
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_PLAN_UPDATED, b.sessionID, plan)
}

func (b *structuredStreamBridge) emitProposedPlan(ev adapters.CanonicalEvent) {
	text := strings.TrimSpace(ev.Text)
	if text == "" {
		return
	}
	b.finalizeActiveThinking()
	b.finalizeActiveText(false)
	b.mu.Lock()
	seq := b.nextSeqLocked()
	b.mu.Unlock()
	id := fmt.Sprintf("blk-plan-%s-%s", b.runID, sanitizeCodexBlockSuffix(ev.BlockID, seq))
	blk := b.blockSource(id).ProposedPlan(ev.Title, clampInlineStreamText(text), fallbackStr(ev.Model, b.fallbackModel))
	b.gw.publishCompletedItem(blk, sessionlog.BlockText, b.toolID, true)
}

func (b *structuredStreamBridge) emitSubagent(ev adapters.CanonicalEvent) {
	if ev.Subagent == nil {
		return
	}
	sub := ev.Subagent
	now := time.Now()
	started := b.resolveSubagentStartMs(sub.ID, sub.StartedAtUnixMs, now.UnixMilli())
	activity := projection.Subagent(b.sessionID, b.toolID, b.fallbackModel, ev, started, now)
	activity.Summary = b.gw.scrubber.ScrubString(activity.Summary)
	activity.Prompt = b.gw.scrubber.ScrubString(activity.Prompt)
	activity.Output = b.gw.scrubber.ScrubString(activity.Output)
	b.gw.upsertAndPublishSubagent(activity)
	b.dispatchSubagentLifecycleHook(sub, activity.Status)
}

func (b *structuredStreamBridge) resolveSubagentStartMs(subID string, incoming, nowMs int64) int64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	if incoming > 0 {
		b.subagentStarts[subID] = incoming
		return incoming
	}
	if prev, ok := b.subagentStarts[subID]; ok && prev > 0 {
		return prev
	}
	b.subagentStarts[subID] = nowMs
	return nowMs
}

func (b *structuredStreamBridge) dispatchSubagentLifecycleHook(sub *adapters.SubagentEvent, status clefpb.SubagentStatus) {
	var hookEvent clefpb.HookEventKind
	b.mu.Lock()
	switch status {
	case clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING, clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING:
		if !b.startedSubagents[sub.ID] {
			b.startedSubagents[sub.ID] = true
			hookEvent = clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START
		}
	case clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED, clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED, clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED:
		if !b.stoppedSubagents[sub.ID] {
			b.stoppedSubagents[sub.ID] = true
			hookEvent = clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_STOP
		}
	}
	b.mu.Unlock()
	if hookEvent == clefpb.HookEventKind_HOOK_EVENT_KIND_UNSPECIFIED {
		return
	}
	matchTarget := fallbackStr(sub.Role, fallbackStr(sub.ToolID, b.toolID))
	b.gw.dispatchHook(context.WithoutCancel(b.ctx), b.projectID, b.sessionID, hookEvent, matchTarget, map[string]any{
		"subagentId": sub.ID,
		"role":       sub.Role,
		"toolId":     fallbackStr(sub.ToolID, b.toolID),
		"model":      fallbackStr(sub.Model, b.fallbackModel),
		"status":     status.String(),
		"summary":    sub.Summary,
	})
}
