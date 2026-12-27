package adapters

import (
	"bytes"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

const (
	codexThreadResume                        = "thread/resume"
	codexThreadFork                          = "thread/fork"
	codexTurnCompleted                       = "turn/completed"
	codexItemCommandExecutionRequestApproval = "item/commandExecution/requestApproval"
	codexItemFileChangeRequestApproval       = "item/fileChange/requestApproval"
	codexItemPermissionsRequestApproval      = "item/permissions/requestApproval"
	codexItemToolRequestUserInput            = "item/tool/requestUserInput"
	codexExecCommandApproval                 = "execCommandApproval"
	codexApplyPatchApproval                  = "applyPatchApproval"
	codexItemAgentMessageDelta               = "item/agentMessage/delta"
	codexItemReasoningDelta                  = "item/reasoning/delta"
	codexItemReasoningSummaryTextDelta       = "item/reasoning/summaryTextDelta"
	codexItemReasoningTextDelta              = "item/reasoning/textDelta"
	codexItemReasoningSummaryPartAdded       = "item/reasoning/summaryPartAdded"
	codexItemCommandExecutionOutputDelta     = "item/commandExecution/outputDelta"
	codexItemFileChangeOutputDelta           = "item/fileChange/outputDelta"
	codexItemPlanDelta                       = "item/plan/delta"
	codexTurnPlanUpdated                     = "turn/plan/updated"
	codexTurnDiffUpdated                     = "turn/diff/updated"
	codexItemFileChangePatchUpdated          = "item/fileChange/patchUpdated"
	codexThreadTokenUsageUpdated             = "thread/tokenUsage/updated"
	codexItemStarted                         = "item/started"
	codexItemCompleted                       = "item/completed"
	codexError                               = "error"
	codexRawResponseItemCompleted            = "rawResponseItem/completed"
)

func isCodexPriorityMethod(method string) bool {
	switch method {
	case codexTurnCompleted,
		codexItemCommandExecutionRequestApproval,
		codexItemFileChangeRequestApproval,
		codexItemPermissionsRequestApproval,
		codexItemToolRequestUserInput,
		codexExecCommandApproval,
		codexApplyPatchApproval:
		return true
	default:
		return false
	}
}

func handleCodexEnvelope(
	env jsonRPCEnvelope,
	turn *codexActiveTurn,
	parsed *parsedTurnRequest,
	state *codexTurnState,
) (bool, error) {
	switch env.Method {
	case codexItemAgentMessageDelta:
		handleCodexMessageDelta(env.Params, parsed, state)
	case codexItemReasoningDelta, codexItemReasoningSummaryTextDelta, codexItemReasoningTextDelta:
		handleCodexReasoningDelta(env.Params, parsed, state)
	case codexItemReasoningSummaryPartAdded:
		handleCodexReasoningSummaryPartAdded(env.Params, parsed, state)
	case codexItemCommandExecutionOutputDelta, codexItemFileChangeOutputDelta:
		handleCodexToolOutputDelta(env.Params, parsed)
	case codexItemPlanDelta, codexTurnPlanUpdated:
		handleCodexPlanDelta(env.Params, parsed)
	case codexTurnDiffUpdated, codexItemFileChangePatchUpdated:
		handleCodexDiffUpdated(env.Params, parsed)
	case codexThreadTokenUsageUpdated:
		handleCodexTokenUsage(env.Params, parsed, state)
	case codexItemStarted, codexItemCompleted:
		handleCodexItemEvent(env.Method, env.Params, parsed, state)
	case codexTurnCompleted:
		return true, handleCodexTurnCompleted(env.Params, parsed, state)
	default:
		handleCodexControlEnvelope(env, turn, parsed, state)
	}
	return false, nil
}

func handleCodexControlEnvelope(env jsonRPCEnvelope, turn *codexActiveTurn, parsed *parsedTurnRequest, state *codexTurnState) {
	switch env.Method {
	case codexItemCommandExecutionRequestApproval,
		codexItemFileChangeRequestApproval,
		codexItemPermissionsRequestApproval,
		codexExecCommandApproval,
		codexApplyPatchApproval:
		handleCodexApprovalRequest(env, turn, parsed, state)
	case codexItemToolRequestUserInput:
		handleCodexUserInputRequest(env, turn, parsed)
	case codexError:
		handleCodexErrorNotification(env.Params, parsed, state)
	}
}

func handleCodexMessageDelta(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexDeltaParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	chunk := firstNonEmptyRaw(p.Delta, p.Text)
	if chunk == "" {
		return
	}
	clean := parsed.scrub(chunk)
	state.appendTurnText(p.ItemID, clean)
	ev := parsed.baseEvent(EventTextDelta)
	ev.BlockID = p.ItemID
	ev.Phase = state.itemPhase(p.ItemID, "")
	ev.Text = clean
	ev.Model = state.model
	parsed.sink(ev)
}

func handleCodexReasoningDelta(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexDeltaParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	chunk := firstNonEmptyRaw(p.Delta, p.Summary, p.Text)
	if chunk == "" {
		return
	}
	ev := parsed.baseEvent(EventThinkingDelta)
	ev.BlockID = p.ItemID
	ev.Text = parsed.scrub(chunk)
	ev.Model = state.model
	parsed.sink(ev)
}

func handleCodexPlanDelta(raw json.RawMessage, parsed *parsedTurnRequest) {
	var p codexPlanParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	rawSteps := p.Steps
	if len(rawSteps) == 0 {
		rawSteps = p.Plan
	}
	steps := make([]PlanStepEvent, 0, len(rawSteps))
	for idx, st := range rawSteps {
		steps = append(steps, PlanStepEvent{
			ID:     firstNonEmpty(st.ID, strconv.Itoa(idx+1)),
			Title:  parsed.scrub(firstNonEmpty(st.Title, st.Step)),
			Status: firstNonEmpty(st.Status, "pending"),
		})
	}
	cleanDelta := parsed.scrub(firstNonEmpty(p.Delta, p.Explanation))
	ev := parsed.baseEvent(EventPlanUpdated)
	ev.BlockID = p.ItemID
	ev.Text = cleanDelta
	ev.PlanObjective = parsed.scrub(firstNonEmpty(p.Objective, p.Explanation, cleanDelta))
	ev.PlanSteps = steps
	parsed.sink(ev)
}

func handleCodexDiffUpdated(raw json.RawMessage, parsed *parsedTurnRequest) {
	var p codexDiffParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	diffText := firstNonEmptyRaw(p.Diff, p.Patch)
	if diffText == "" {
		return
	}
	cleanDiff := parsed.scrub(diffText)
	added, deleted := countUnifiedDiffLines(cleanDiff)
	filePath := extractFirstDiffFilePath(cleanDiff)
	ev := parsed.baseEvent(EventDiff)
	ev.BlockID = p.ItemID
	ev.Title = firstNonEmpty(p.Title, "turn_diff")
	ev.FilePath = filePath
	ev.AddedLines = added
	ev.DeletedLines = deleted
	ev.Text = cleanDiff
	parsed.sink(ev)
}

func handleCodexTokenUsage(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexTokenUsageParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	if p.TokenUsage != nil && p.TokenUsage.ModelContextWindow > 0 {
		state.contextWindow = p.TokenUsage.ModelContextWindow
	}
	if p.TokenUsage != nil && p.TokenUsage.Last != nil && hasCodexUsageCounts(p.TokenUsage.Last) {
		applyCodexBreakdown(p.TokenUsage.Last, state)
		emitCodexUsageUpdated(parsed, state)
		return
	}
	if p.TokenUsage != nil && p.TokenUsage.Total != nil {
		applyCodexBreakdown(p.TokenUsage.Total, state)
		emitCodexUsageUpdated(parsed, state)
		return
	}
	if p.Usage != nil {
		applyCodexBreakdown(p.Usage, state)
		emitCodexUsageUpdated(parsed, state)
		return
	}
	applyCodexBreakdown(&codexTokenBreakdown{
		InputTokens:           p.InputTokens,
		OutputTokens:          p.OutputTokens,
		CachedInputTokens:     p.CachedInputTokens,
		CacheWriteTokens:      p.CacheWriteTokens,
		CacheWriteInputTokens: p.CacheWriteInputTokens,
		CostUSD:               p.CostUSD,
	}, state)
	emitCodexUsageUpdated(parsed, state)
}

func emitCodexUsageUpdated(parsed *parsedTurnRequest, state *codexTurnState) {
	if state.inputTokens+state.outputTokens <= 0 {
		return
	}
	ev := state.usageEvent(parsed)
	ev.ContextWindow = state.contextWindow
	ev.CostUSD = state.costUSD
	parsed.sink(ev)
}

func hasCodexUsageCounts(b *codexTokenBreakdown) bool {
	return b.InputTokens > 0 || b.OutputTokens > 0 || b.CachedInputTokens > 0
}

func applyCodexBreakdown(b *codexTokenBreakdown, state *codexTurnState) {
	if b.InputTokens > 0 {
		state.inputTokens = b.InputTokens
	}
	if b.OutputTokens > 0 {
		state.outputTokens = b.OutputTokens
	}
	if b.CachedInputTokens > 0 {
		state.cacheReadTokens = b.CachedInputTokens
	}
	if b.CacheWriteInputTokens > 0 {
		state.cacheWriteTokens = b.CacheWriteInputTokens
	}
	if b.CacheWriteTokens > 0 {
		state.cacheWriteTokens = b.CacheWriteTokens
	}
	if b.CostUSD > 0 {
		state.costUSD = b.CostUSD
	}
}

func handleCodexApprovalRequest(env jsonRPCEnvelope, turn *codexActiveTurn, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexApprovalParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		return
	}
	reqID := firstNonEmpty(p.RequestID, p.ApprovalID, p.ItemID, p.CallID, normalizeRPCID(env.ID))
	turn.recordApproval(reqID, codexPendingApproval{
		rpcID:       env.ID,
		method:      env.Method,
		permissions: p.Permissions,
	})

	kind := firstNonEmpty(p.Kind, defaultCodexApprovalKind(env.Method))
	target := firstNonEmpty(p.Command, strings.Join(p.ParsedCmd, " "), p.Target, p.GrantRoot, p.Cwd, kind)
	scope := firstNonEmpty(p.ImpactScope, p.Reason, p.Cwd)
	if paths := state.fileTargets[p.ItemID]; paths != "" && kind == "file_change" {
		if target != kind && target != paths {
			paths += "\n" + target
		}
		target = paths
		scope = firstNonEmpty(scope, target)
	}

	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.BlockID = reqID
	ev.Approval = &ApprovalPrompt{
		RequestID:   reqID,
		Kind:        kind,
		Target:      parsed.scrub(target),
		ImpactScope: parsed.scrub(scope),
	}
	parsed.sink(ev)
}

func defaultCodexApprovalKind(method string) string {
	switch method {
	case codexItemFileChangeRequestApproval, codexApplyPatchApproval:
		return "file_change"
	case codexItemPermissionsRequestApproval:
		return "permissions"
	default:
		return "command_execution"
	}
}

func handleCodexErrorNotification(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexErrorNotificationParams
	if err := json.Unmarshal(raw, &p); err != nil || p.Error == nil {
		return
	}
	msg := strings.TrimSpace(p.Error.Message)
	extra := strings.TrimSpace(string(p.Error.CodexErrorInfo))
	if msg == "" && extra == "" {
		return
	}
	clean := parsed.scrub(firstNonEmpty(msg, extra))
	if rl := ClassifyRateLimitText(parsed.toolID, clean+" "+parsed.scrub(extra)); rl != nil {
		rl.RawMessage = clean
		state.lastRateLimit = rl
	}
	if p.WillRetry {
		return
	}
	state.lastErrMsg = clean
	ev := parsed.baseEvent(EventError)
	ev.ErrMsg = clean
	parsed.sink(ev)
}

func handleCodexTurnCompleted(
	raw json.RawMessage,
	parsed *parsedTurnRequest,
	state *codexTurnState,
) error {
	var p codexTurnCompletedParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil
	}
	if p.Turn != nil && state.images.matches(p.ThreadID, p.Turn.ID) && bytes.Contains(raw, []byte(`"imageGeneration"`)) {
		handleCompletedImages(raw, parsed, state)
	}
	if state.text.Len() == 0 && p.Text != "" {
		state.text.WriteString(parsed.scrub(p.Text))
	}
	status, errMsg, errInfo := extractCodexCompletionStatus(p)
	parsed.sink(parsed.completedEvent(state.buildResult()))

	if status == toolStatusFailed || errMsg != "" || errInfo != "" {
		cleanErr := parsed.scrub(firstNonEmpty(errMsg, state.lastErrMsg, errInfo, "codex turn failed"))
		errEv := parsed.baseEvent(EventError)
		errEv.ErrMsg = cleanErr
		parsed.sink(errEv)
		if rl := ClassifyRateLimitText(parsed.toolID, cleanErr+" "+parsed.scrub(errInfo)); rl != nil {
			rl.RawMessage = cleanErr
			return rl
		}
		if state.lastRateLimit != nil {
			return state.lastRateLimit
		}
		return errors.New(cleanErr)
	}
	return nil
}

func extractCodexCompletionStatus(p codexTurnCompletedParams) (string, string, string) {
	status := strings.ToLower(strings.TrimSpace(p.Status))
	errMsg := ""
	errInfo := ""
	if p.Error != nil {
		errMsg = p.Error.Message
		errInfo = strings.TrimSpace(string(p.Error.CodexErrorInfo))
	}
	if p.Turn == nil {
		return status, errMsg, errInfo
	}
	if status == "" {
		status = strings.ToLower(strings.TrimSpace(p.Turn.Status))
	}
	if p.Turn.Error == nil {
		return status, errMsg, errInfo
	}
	if errMsg == "" {
		errMsg = p.Turn.Error.Message
	}
	if errInfo == "" {
		errInfo = strings.TrimSpace(string(p.Turn.Error.CodexErrorInfo))
	}
	return status, errMsg, errInfo
}
