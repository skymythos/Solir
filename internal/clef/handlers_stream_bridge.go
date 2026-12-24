package clef

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const (
	maxInlineStreamBytes    = 48 * 1024
	inlineTruncationNotice  = "\n... [output truncated for inline display]"
	defaultFinalAnswerPhase = "final_answer"
	defaultReasoningTitle   = "Reasoning"
	compactionToolKind      = "compaction"
)

type activeTextStream struct {
	pending string
	blockID string
	itemKey string
	phase   string
	model   string
	buf     strings.Builder
}

type activeThinkingStream struct {
	blockID   string
	itemKey   string
	model     string
	startedAt time.Time
	buf       strings.Builder
}

type activeToolStream struct {
	blockID   string
	itemKey   string
	title     string
	toolKind  string
	command   string
	cwd       string
	filePath  string
	startedAt time.Time
	buf       strings.Builder
	truncated bool
	completed bool
}

type structuredStreamBridge struct {
	agentMode     string
	workDir       string
	readOnly      bool
	eventMu       sync.Mutex
	finished      bool
	gw            *Gateway
	ctx           context.Context
	conn          *peerConn
	sessionID     string
	projectID     string
	runID         string
	toolID        string
	fallbackModel string
	mainBlockID   string

	mu               sync.Mutex
	seq              int
	streamedText     bool
	emittedError     bool
	lastErrorMsg     string
	emittedFileDiff  bool
	activeText       *activeTextStream
	activeThink      *activeThinkingStream
	tools            map[string]*activeToolStream
	startedSubagents map[string]bool
	stoppedSubagents map[string]bool
	subagentStarts   map[string]int64
	approvalWG       sync.WaitGroup
}

func newStructuredStreamBridge(
	gw *Gateway,
	ctx context.Context,
	conn *peerConn,
	sessionID, projectID, runID, toolID, fallbackModel, mainBlockID string,
) *structuredStreamBridge {
	return &structuredStreamBridge{
		gw:               gw,
		ctx:              ctx,
		conn:             conn,
		sessionID:        sessionID,
		projectID:        projectID,
		runID:            runID,
		toolID:           toolID,
		fallbackModel:    fallbackModel,
		mainBlockID:      mainBlockID,
		tools:            make(map[string]*activeToolStream),
		startedSubagents: make(map[string]bool),
		stoppedSubagents: make(map[string]bool),
		subagentStarts:   make(map[string]int64),
	}
}

func (b *structuredStreamBridge) didStreamText() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.streamedText
}

func (b *structuredStreamBridge) didEmitError() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.emittedError
}

func (b *structuredStreamBridge) nextSeqLocked() int {
	b.seq++
	return b.seq
}

func (b *structuredStreamBridge) handleEvent(ev adapters.CanonicalEvent) {
	b.eventMu.Lock()
	defer b.eventMu.Unlock()
	if b.finished || b.ctx.Err() != nil {
		return
	}
	switch ev.Kind {
	case adapters.EventCapabilitiesChanged:
		sess := b.gw.sessionSnapshot(b.sessionID)
		if sess.GetLatestRun().GetRunId() == b.runID && sess.ToolId == b.toolID {
			b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, b.sessionID, sess)
		}
	case adapters.EventTextDelta:
		b.emitTextDelta(ev)
	case adapters.EventThinkingDelta:
		b.emitThinkingDelta(ev)
	case adapters.EventToolCall:
		b.emitToolStarted(ev)
	case adapters.EventToolDelta:
		b.emitToolDelta(ev)
	case adapters.EventToolCompleted:
		b.emitToolCompleted(ev)
	case adapters.EventDiff:
		b.emitDiff(ev)
	default:
		b.handleControlEvent(ev)
	}
}

func (b *structuredStreamBridge) handleControlEvent(ev adapters.CanonicalEvent) {
	switch ev.Kind {
	case adapters.EventPlanUpdated:
		b.emitPlan(ev)
	case adapters.EventPlanProposed:
		b.emitProposedPlan(ev)
	case adapters.EventSubagentUpdated:
		b.emitSubagent(ev)
	case adapters.EventImageFallback:
		b.gw.publishImageFallback(b.sessionID, b.runID, b.toolID)
	case adapters.EventCompaction:
		b.emitCompaction(ev)
	case adapters.EventUsageUpdated:
		b.emitUsage(ev)
	case adapters.EventError:
		b.emitErrorNotice(ev)
	case adapters.EventApprovalNeeded:
		if ev.Approval != nil {
			b.spawnApprovalHandler(*ev.Approval)
		}
	case adapters.EventUserInputNeeded:
		if ev.UserInput != nil {
			b.spawnUserInputHandler(*ev.UserInput)
		}
	}
}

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
	if delta == "" {
		return
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, b.sessionID, &clefpb.ItemDelta{
		SessionId: b.sessionID,
		BlockId:   blockID,
		Delta:     delta,
	})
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
	if delta != "" {
		b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, b.sessionID, &clefpb.ItemDelta{
			SessionId: b.sessionID,
			BlockId:   blockID,
			Delta:     delta,
		})
	}
}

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

	if blockID == "" || delta == "" {
		return
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, b.sessionID, &clefpb.ItemDelta{
		SessionId: b.sessionID,
		BlockId:   blockID,
		Delta:     delta,
	})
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
			Phase:  "proposed_plan",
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

func (b *structuredStreamBridge) emitCompaction(ev adapters.CanonicalEvent) {
	b.mu.Lock()
	seq := b.nextSeqLocked()
	b.mu.Unlock()
	blk := &clefpb.StreamBlock{
		Id:        fmt.Sprintf("blk-compact-%s-%s", b.runID, sanitizeCodexBlockSuffix(ev.BlockID, seq)),
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE,
		ToolId:    b.toolID,
		Title:     fallbackStr(ev.Title, "Context compacted"),
		Content:   fallbackStr(ev.Text, "Earlier conversation context was compacted."),
		Streaming: false,
		Meta: &clefpb.StreamBlockMeta{
			TurnId:   b.runID,
			ToolKind: compactionToolKind,
		},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishCompletedItem(blk, sessionlog.BlockNotice, b.toolID, true)
	b.gw.dispatchHook(context.WithoutCancel(b.ctx), b.projectID, b.sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT, b.toolID, map[string]any{
		"blockId": blk.GetId(),
		"title":   blk.GetTitle(),
		"toolId":  b.toolID,
		"source":  "stream",
	})
}

func (b *structuredStreamBridge) emitUsage(ev adapters.CanonicalEvent) {
	total := ev.InputTokens + ev.OutputTokens
	if total <= 0 {
		return
	}
	model := fallbackStr(ev.Model, b.fallbackModel)
	window := ev.ContextWindow
	if window <= 0 {
		window = tools.ContextWindowForModel(b.toolID, model)
	}
	usage := &clefpb.ContextUsage{
		InputTokens:      ev.InputTokens,
		CachedTokens:     ev.CacheReadTokens,
		CacheWriteTokens: ev.CacheWriteTokens,
		OutputTokens:     ev.OutputTokens,
		TotalTokens:      total,
		ContextWindow:    window,
		Model:            model,
		Cli:              b.toolID,
		Source:           "reported",
		CostUsd:          ev.CostUSD,
	}
	b.gw.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_USAGE_UPDATED, b.sessionID, usage)
}

func (b *structuredStreamBridge) emitErrorNotice(ev adapters.CanonicalEvent) {
	msg := strings.TrimSpace(ev.ErrMsg)
	if msg == "" {
		return
	}
	b.mu.Lock()
	if b.lastErrorMsg == msg {
		b.mu.Unlock()
		return
	}
	b.lastErrorMsg = msg
	b.emittedError = true
	seq := b.nextSeqLocked()
	b.mu.Unlock()
	blk := &clefpb.StreamBlock{
		Id:        fmt.Sprintf("blk-err-%s-%d", b.runID, seq),
		SessionId: b.sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE,
		ToolId:    b.toolID,
		Title:     "Error",
		Content:   clampInlineStreamText(msg),
		Streaming: false,
		Meta: &clefpb.StreamBlockMeta{
			TurnId:  b.runID,
			IsError: true,
		},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	b.gw.publishCompletedItem(blk, sessionlog.BlockNotice, b.toolID, true)
}

func (b *structuredStreamBridge) finish() {
	b.eventMu.Lock()
	b.finished = true
	b.eventMu.Unlock()
	b.approvalWG.Wait()
	b.finalizeActiveThinking()
	b.finalizeActiveText(true)
	b.finalizeOpenTools()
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
	extracted := extractA2uiFromCLIOutput(rawContent)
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

func (g *Gateway) publishCompletedItem(blk *clefpb.StreamBlock, kind sessionlog.StreamBlockKind, tool string, persist bool) {
	if persist && g.cfg.Sessions != nil {
		event, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: blk.SessionId, CLI: tool, Type: "item.completed", BlockID: blk.Id, BlockKind: kind, Payload: buildStreamBlockLogPayload(blk, tool)})
		if err != nil {
			slog.Warn("persist completed block", "sessionId", blk.SessionId, "block", blk.Id, "err", err)
		}
		if blk.Meta == nil {
			blk.Meta = &clefpb.StreamBlockMeta{}
		}
		blk.Meta.EventSeq = event.Seq
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, blk.SessionId, blk)
}

func buildStreamBlockLogPayload(blk *clefpb.StreamBlock, cli string) map[string]any {
	payload := map[string]any{
		"content": blk.GetContent(),
		"cli":     cli,
	}
	if title := blk.GetTitle(); title != "" {
		payload["title"] = title
	}
	if blk.GetRole() == clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM {
		payload["role"] = "system"
	}
	meta := blk.GetMeta()
	if meta == nil {
		return payload
	}
	putNonEmpty(payload, "turnId", meta.GetTurnId())
	putNonEmpty(payload, "phase", meta.GetPhase())
	putNonEmpty(payload, "command", meta.GetCommand())
	putNonEmpty(payload, "cwd", meta.GetCwd())
	putNonEmpty(payload, "filePath", meta.GetFilePath())
	putNonEmpty(payload, "toolKind", meta.GetToolKind())
	putNonEmpty(payload, "toolStatus", meta.GetToolStatus())
	putNonEmpty(payload, "attachmentUri", meta.GetAttachmentUri())
	putNonEmpty(payload, "model", meta.GetModel())
	putNonEmpty(payload, "checkpointId", meta.GetCheckpointId())
	if meta.GetEventSeq() > 0 {
		payload["eventSeq"] = meta.GetEventSeq()
	}
	if meta.GetHasGitCheckpoint() {
		payload["hasGitCheckpoint"] = true
	}
	if meta.GetDurationMs() > 0 {
		payload["durationMs"] = meta.GetDurationMs()
	}
	if meta.GetAdded() > 0 {
		payload["added"] = meta.GetAdded()
	}
	if meta.GetDeleted() > 0 {
		payload["deleted"] = meta.GetDeleted()
	}
	if meta.GetHasExitCode() {
		payload["hasExitCode"] = true
		payload["exitCode"] = meta.GetExitCode()
	}
	if meta.GetIsError() {
		payload["isError"] = true
	}
	return payload
}

func putNonEmpty(m map[string]any, k, v string) {
	if v != "" {
		m[k] = v
	}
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
