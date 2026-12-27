package clef

import (
	"context"
	"fmt"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const phaseProposedPlan = "proposed_plan"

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

	meta := &clefpb.StreamBlockMeta{
		TurnId:     b.runID,
		FilePath:   ev.FilePath,
		Added:      ev.AddedLines,
		Deleted:    ev.DeletedLines,
		ToolKind:   ev.ToolKind,
		ToolStatus: fallbackStr(ev.ToolStatus, "completed"),
		DurationMs: ev.DurationMs,
		IsError:    ev.IsError,
	}
	blk := &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF,
		ToolId:    b.toolID,
		Title:     fallbackStr(ev.Title, "Workspace Diff"),
		Content:   clampInlineStreamText(ev.Text),
		Streaming: false,
		Meta:      meta,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishCompletedItem(blk, sessionlog.BlockDiff, b.toolID, true)
}

func (b *structuredStreamBridge) emitPlan(ev adapters.CanonicalEvent) {
	if strings.TrimSpace(ev.PlanObjective) == "" && len(ev.PlanSteps) == 0 {
		return
	}
	steps := make([]*clefpb.PlanStep, 0, len(ev.PlanSteps))
	for _, st := range ev.PlanSteps {
		steps = append(steps, &clefpb.PlanStep{
			Id:     st.ID,
			Title:  st.Title,
			Status: mapPlanStepStatusPB(st.Status),
		})
	}
	plan := &clefpb.PlanGoalState{
		SessionId: b.sessionID,
		Objective: strings.TrimSpace(ev.PlanObjective),
		Steps:     steps,
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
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
	blk := &clefpb.StreamBlock{
		Id:        fmt.Sprintf("blk-plan-%s-%s", b.runID, sanitizeCodexBlockSuffix(ev.BlockID, seq)),
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT,
		ToolId:    b.toolID,
		Title:     fallbackStr(ev.Title, "Proposed Plan"),
		Content:   clampInlineStreamText(text),
		Streaming: false,
		Meta: &clefpb.StreamBlockMeta{
			TurnId: b.runID,
			Phase:  phaseProposedPlan,
			Model:  fallbackStr(ev.Model, b.fallbackModel),
		},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishCompletedItem(blk, sessionlog.BlockText, b.toolID, true)
}

func (b *structuredStreamBridge) emitSubagent(ev adapters.CanonicalEvent) {
	if ev.Subagent == nil {
		return
	}
	sub := ev.Subagent
	status := mapSubagentStatusPB(sub.Status)
	nowMs := time.Now().UTC().UnixMilli()
	startedAtMs := b.resolveSubagentStartMs(sub.ID, sub.StartedAtUnixMs, nowMs)
	durationMs := resolveSubagentDurationMs(sub.DurationMs, ev.DurationMs, startedAtMs, nowMs, status)
	promptText, outputText := resolveSubagentPromptAndOutput(sub, ev.Text, status)
	inTok, outTok := resolveSubagentTokens(sub, ev)

	activity := &clefpb.SubagentActivity{
		Id:              sub.ID,
		ParentSessionId: b.sessionID,
		ChildSessionId:  strings.TrimSpace(sub.ChildSessionID),
		Role:            sub.Role,
		ToolId:          fallbackStr(sub.ToolID, b.toolID),
		Model:           fallbackStr(sub.Model, b.fallbackModel),
		Status:          status,
		Summary:         b.gw.scrubber.ScrubString(sub.Summary),
		UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
		Prompt:          b.gw.scrubber.ScrubString(promptText),
		Output:          b.gw.scrubber.ScrubString(outputText),
		StartedAtUnixMs: startedAtMs,
		DurationMs:      durationMs,
		InputTokens:     inTok,
		OutputTokens:    outTok,
		ToolCalls:       append([]string(nil), sub.ToolCalls...),
	}
	b.gw.upsertAndPublishSubagent(activity)
	b.dispatchSubagentLifecycleHook(sub, status)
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

func resolveSubagentDurationMs(subDur, evDur, startedAtMs, nowMs int64, status clefpb.SubagentStatus) int64 {
	if subDur > 0 {
		return subDur
	}
	if evDur > 0 {
		return evDur
	}
	if isTerminalSubagentStatus(status) && startedAtMs > 0 {
		return max(nowMs-startedAtMs, 1)
	}
	return 0
}

func resolveSubagentPromptAndOutput(sub *adapters.SubagentEvent, evText string, status clefpb.SubagentStatus) (string, string) {
	promptText := strings.TrimSpace(sub.Prompt)
	if promptText == "" && !isTerminalSubagentStatus(status) {
		promptText = strings.TrimSpace(sub.Summary)
	}
	outputText := strings.TrimSpace(sub.Output)
	if outputText == "" {
		outputText = strings.TrimSpace(evText)
	}
	if outputText == "" && isTerminalSubagentStatus(status) {
		outputText = strings.TrimSpace(sub.Summary)
	}
	return promptText, outputText
}

func resolveSubagentTokens(sub *adapters.SubagentEvent, ev adapters.CanonicalEvent) (int64, int64) {
	inTok := sub.InputTokens
	if inTok <= 0 {
		inTok = ev.InputTokens
	}
	outTok := sub.OutputTokens
	if outTok <= 0 {
		outTok = ev.OutputTokens
	}
	return inTok, outTok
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

func mapPlanStepStatusPB(raw string) clefpb.PlanStepStatus {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "completed", "done":
		return clefpb.PlanStepStatus_PLAN_STEP_STATUS_COMPLETED
	case "inprogress", "in_progress", "running":
		return clefpb.PlanStepStatus_PLAN_STEP_STATUS_IN_PROGRESS
	case "blocked", "failed":
		return clefpb.PlanStepStatus_PLAN_STEP_STATUS_BLOCKED
	default:
		return clefpb.PlanStepStatus_PLAN_STEP_STATUS_PENDING
	}
}

func mapSubagentStatusPB(raw string) clefpb.SubagentStatus {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "running", "in_progress", "inprogress":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING
	case "waiting_approval":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_WAITING_APPROVAL
	case "completed", "done":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED
	case "failed", "error":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED
	case "interrupted", "cancelled", "canceled":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	default:
		return clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING
	}
}
