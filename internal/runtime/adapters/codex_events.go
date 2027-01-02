package adapters

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

const (
	codexAccountUpdated                      = "account/updated"
	codexModelListChanged                    = "model/list/changed"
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
	case codexTurnCompleted, mcpwire.CodexElicitation,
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
	env agentio.Envelope,
	turn *codexActiveTurn,
	parsed *parsedTurnRequest,
	state *codexTurnState,
) (bool, error) {
	switch env.Method {
	case mcpwire.CodexElicitation:
		err := handleCodexToolApproval(env, turn, parsed, state)
		return err != nil, err
	case codexAccountUpdated:
		emitCodexAccountUpdated(env.Params, parsed)
	case codexItemAgentMessageDelta:
		handleCodexDelta(EventTextDelta, env.Params, parsed, state)
	case codexItemReasoningDelta, codexItemReasoningSummaryTextDelta, codexItemReasoningTextDelta:
		handleCodexDelta(EventThinkingDelta, env.Params, parsed, state)
	case codexItemReasoningSummaryPartAdded:
		handleCodexReasoningSummaryPartAdded(env.Params, parsed, state)
	case codexItemCommandExecutionOutputDelta, codexItemFileChangeOutputDelta:
		handleCodexDelta(EventToolDelta, env.Params, parsed, state)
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

func handleCodexControlEnvelope(env agentio.Envelope, turn *codexActiveTurn, parsed *parsedTurnRequest, state *codexTurnState) {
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

func handleCodexDelta(kind EventKind, raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexDeltaParams
	if json.Unmarshal(raw, &p) != nil || (kind == EventToolDelta && strings.TrimSpace(p.ItemID) == "") {
		return
	}
	chunk := cmp.Or(p.Delta, p.Text)
	if kind == EventThinkingDelta {
		chunk = cmp.Or(p.Delta, p.Summary, p.Text)
	}
	if chunk == "" {
		return
	}
	if kind == EventTextDelta {
		state.emitMessage(parsed, p.ItemID, chunk, "")
		return
	}
	ev := parsed.baseEvent(kind)
	ev.BlockID = p.ItemID
	ev.Text = parsed.scrub(chunk)
	if kind == EventThinkingDelta {
		ev.Model = state.model
	}
	parsed.sink(ev)
}

func (s *codexTurnState) emitMessage(p *parsedTurnRequest, itemID, text, phase string) {
	ev := p.baseEvent(EventTextDelta)
	ev.BlockID = itemID
	ev.Phase = firstNonEmpty(s.itemState(itemID).phase, phase)
	ev.Text = p.scrub(text)
	ev.Model = s.model
	s.appendTurnText(itemID, ev.Text)
	p.sink(ev)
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
	diffText := cmp.Or(p.Diff, p.Patch)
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
	if json.Unmarshal(raw, &p) != nil {
		return
	}
	if p.TokenUsage != nil {
		state.contextWindow = positiveOr(p.TokenUsage.ModelContextWindow, state.contextWindow)
	}
	b := p.breakdown()
	state.updateTokens(b.InputTokens, b.OutputTokens, b.CachedInputTokens, positiveOr(b.CacheWriteTokens, b.CacheWriteInputTokens))
	state.costUSD = positiveOr(b.CostUSD, state.costUSD)
	if state.inputTokens+state.outputTokens > 0 {
		state.emitUsage(parsed, 0)
	}
}

func (p *codexTokenUsageParams) breakdown() *codexTokenBreakdown {
	if box := p.TokenUsage; box != nil {
		if last := box.Last; last != nil && (last.InputTokens > 0 || last.OutputTokens > 0 || last.CachedInputTokens > 0) {
			return last
		}
		if box.Total != nil {
			return box.Total
		}
	}
	if p.Usage != nil {
		return p.Usage
	}
	return &p.codexTokenBreakdown
}

func handleCodexToolApproval(env agentio.Envelope, turn *codexActiveTurn, parsed *parsedTurnRequest, state *codexTurnState) error {
	requestID := agentio.ID(env.ID)
	if requestID == "" {
		return nil
	}
	call, ok := state.mcp.Take(env.Params, turn.threadID, turn.getTurnID())
	if !ok {
		return turn.worker.Respond(env.ID, mcpwire.CodexToolAnswer(false), nil)
	}
	id := "mcp-" + requestID
	turn.recordApproval(id, codexPendingApproval{rpcID: env.ID, method: env.Method})
	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.BlockID = id
	ev.Approval = &ApprovalPrompt{RequestID: id, Kind: "tool_execution", Target: parsed.scrub(call.Target()), ImpactScope: parsed.scrub(call.Arguments)}
	if parsed.toolID == "codex" && call.Server == "solir_coordinator" && call.Tool == "project_dispatch_thread" && call.HasPrompt {
		ev.Approval.CoordinatorProject = parsed.coordinatorProject()
	}
	parsed.sink(ev)
	return nil
}

func handleCodexApprovalRequest(env agentio.Envelope, turn *codexActiveTurn, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexApprovalParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		return
	}
	reqID := firstNonEmpty(p.RequestID, p.ApprovalID, p.ItemID, p.CallID, agentio.ID(env.ID))
	turn.recordApproval(reqID, codexPendingApproval{
		rpcID:       env.ID,
		method:      env.Method,
		permissions: p.Permissions,
	})

	kind := defaultCodexApprovalKind(env.Method)
	target := firstNonEmpty(p.Command, strings.Join(p.ParsedCmd, " "), p.Target, p.GrantRoot, p.Cwd, kind)
	scope := firstNonEmpty(p.ImpactScope, p.Reason, p.Cwd)
	verifiedPath := ""
	if meta := state.items[p.ItemID]; meta != nil && meta.fileTargets != "" && kind == "file_change" {
		if p.GrantRoot == "" && (target == kind || target == meta.fileTargets) {
			verifiedPath = meta.verifiedPath
		}
		paths := meta.fileTargets
		if target != kind && target != paths {
			paths += "\n" + target
		}
		target = paths
		scope = firstNonEmpty(scope, target)
	}

	ev := parsed.baseEvent(EventApprovalNeeded)
	ev.BlockID = reqID
	ev.Approval = &ApprovalPrompt{
		VerifiedPath:    verifiedPath,
		VerifiedCommand: parsed.verifiesCodexCommand(kind, &p),
		RequestID:       reqID,
		Kind:            kind,
		Target:          parsed.scrub(target),
		ImpactScope:     parsed.scrub(scope),
	}
	parsed.sink(ev)
}

func (parsed *parsedTurnRequest) verifiesCodexCommand(kind string, p *codexApprovalParams) bool {
	if kind != "command_execution" || p.GrantRoot != "" {
		return false
	}
	if p.Kind != "" && p.Kind != "command" && p.Kind != kind {
		return false
	}
	if hasCodexJSONPayload(p.Permissions) || hasCodexJSONPayload(p.AdditionalPermissions) || hasCodexJSONPayload(p.NetworkApprovalContext) {
		return false
	}
	return parsed.verifiesCommand(p.Command, p.Cwd)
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
	parsed.emitError(clean)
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
		parsed.emitError(cleanErr)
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

func emitCodexAccountUpdated(raw json.RawMessage, parsed *parsedTurnRequest) {
	if isCodexRoutingReadyAccountUpdate(raw) {
		return
	}
	parsed.sink(parsed.baseEvent(EventCapabilitiesChanged))
}

func isCodexRoutingReadyAccountUpdate(raw json.RawMessage) bool {
	if len(bytes.TrimSpace(raw)) == 0 {
		return false
	}
	var p struct {
		Reason string `json:"reason"`
	}
	if json.Unmarshal(raw, &p) != nil {
		return false
	}
	return p.Reason == "workspaceRoutingReady"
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
