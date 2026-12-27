package adapters

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

func extractACPSessionID(raw json.RawMessage) string {
	var hdr acpSessionHeader
	if err := json.Unmarshal(raw, &hdr); err != nil {
		return ""
	}
	return strings.TrimSpace(hdr.SessionID)
}

func handleACPEnvelope(
	env jsonRPCEnvelope,
	sess *acpActiveSession,
	parsed *parsedTurnRequest,
	state *acpTurnState,
) {
	switch env.Method {
	case acpMethodSolirCapabilities:
		parsed.sink(parsed.baseEvent(EventCapabilitiesChanged))
	case acpMethodSessionUpdate:
		handleACPSessionUpdate(env.Params, parsed, state)
	case acpMethodSessionRequestPermission:
		handleACPPermissionRequest(env, sess, parsed, state)
	default:
		sess.handleReverseRequest(env, parsed)
	}
}

func handleACPSessionUpdate(raw json.RawMessage, parsed *parsedTurnRequest, state *acpTurnState) {
	var p acpSessionUpdateParams
	if err := json.Unmarshal(raw, &p); err != nil || p.Update == nil {
		return
	}
	u := p.Update
	switch u.SessionUpdate {
	case acpUpdateAgentMessageChunk:
		handleACPMessageChunk(u, parsed, state)
	case acpUpdateAgentThoughtChunk:
		handleACPThoughtChunk(u, parsed, state)
	case acpUpdateToolCall, acpUpdateToolCallUpdate:
		handleACPToolUpdate(u, parsed, state)
	case acpUpdatePlan:
		handleACPPlanUpdate(u, parsed)
	case acpUpdateUsageUpdate:
		applyACPUsageUpdate(u, parsed, state)
	}
}

func handleACPMessageChunk(u *acpSessionUpdate, parsed *parsedTurnRequest, state *acpTurnState) {
	chunk := extractACPUpdateText(u)
	if chunk == "" {
		return
	}
	clean := parsed.scrub(chunk)
	state.text.WriteString(clean)
	ev := parsed.baseEvent(EventTextDelta)
	ev.Text = clean
	ev.Model = state.model
	parsed.sink(ev)
}

func handleACPThoughtChunk(u *acpSessionUpdate, parsed *parsedTurnRequest, state *acpTurnState) {
	chunk := extractACPUpdateText(u)
	if chunk == "" {
		return
	}
	ev := parsed.baseEvent(EventThinkingDelta)
	ev.Text = parsed.scrub(chunk)
	ev.Model = state.model
	parsed.sink(ev)
}

func handleACPToolUpdate(u *acpSessionUpdate, parsed *parsedTurnRequest, state *acpTurnState) {
	contentText, diffs := parseACPUpdateContent(u.Content)
	if u.Diff != "" {
		added, deleted := countUnifiedDiffLines(u.Diff)
		diffs = append([]acpDiffContent{{Diff: u.Diff, Added: added, Deleted: deleted}}, diffs...)
	}
	emitACPDiffEvents(u, diffs, parsed)

	if len(diffs) > 0 && u.Status == "" && contentText == "" && len(u.RawOutput) == 0 {
		return
	}
	emitACPToolLifecycleEvent(u, contentText, parsed, state)
}

func emitACPDiffEvents(u *acpSessionUpdate, diffs []acpDiffContent, parsed *parsedTurnRequest) {
	locPaths := extractACPLocationPaths(u.Locations)
	defaultPath := ""
	if len(locPaths) > 0 {
		defaultPath = locPaths[0]
	}
	for idx, d := range diffs {
		ev := parsed.baseEvent(EventDiff)
		ev.BlockID = u.ToolCallID
		if idx > 0 && ev.BlockID != "" {
			ev.BlockID = fmt.Sprintf("%s-diff-%d", ev.BlockID, idx)
		}
		ev.Title = parsed.scrub(firstNonEmpty(u.Title, u.Name, u.Kind, "diff"))
		ev.FilePath = parsed.scrub(firstNonEmpty(d.Path, defaultPath))
		ev.ToolKind = "edit"
		ev.AddedLines = d.Added
		ev.DeletedLines = d.Deleted
		ev.Text = parsed.scrub(d.Diff)
		parsed.sink(ev)
	}
}

func emitACPToolLifecycleEvent(u *acpSessionUpdate, contentText string, parsed *parsedTurnRequest, state *acpTurnState) {
	toolStatus, terminal, isErr := normalizeACPToolStatus(u.Status)
	rawOutText, exitCode, hasExit := extractACPRawOutput(u.RawOutput)
	outText := firstNonEmpty(contentText, rawOutText, u.Text)
	cmdText, filePath := acpToolInput(u.RawInput)
	locPaths := extractACPLocationPaths(u.Locations)
	if len(locPaths) > 0 {
		filePath = locPaths[0]
	}

	kind := EventToolCall
	previous, alreadyStarted := state.startedTools[u.ToolCallID]
	if terminal {
		kind = EventToolCompleted
	} else if alreadyStarted && outText != "" {
		kind = EventToolDelta
	}
	ev := parsed.baseEvent(kind)
	ev.BlockID = u.ToolCallID
	ev.Title = parsed.scrub(firstNonEmpty(u.Title, u.Name, previous.title, u.Kind, "tool_call"))
	ev.ToolKind = mapACPToolKind(firstNonEmpty(u.Kind, previous.kind), u.Name)
	if ev.ToolKind == "other" && cmdText != "" {
		ev.ToolKind = "command"
	}
	ev.ToolStatus = toolStatus
	ev.Command = parsed.scrub(firstNonEmpty(cmdText, previous.command))
	ev.FilePath = parsed.scrub(firstNonEmpty(filePath, previous.path))
	ev.ExitCode = exitCode
	ev.HasExitCode = hasExit
	ev.IsError = isErr || (hasExit && exitCode != 0)
	ev.Text = parsed.scrub(firstNonEmpty(outText, toolStatus))
	if terminal {
		delete(state.startedTools, u.ToolCallID)
		parsed.attachEmbeddedApp(&ev, u.RawInput, u.RawOutput)
	} else if u.ToolCallID != "" {
		state.startedTools[u.ToolCallID] = acpToolSummary{title: ev.Title, kind: ev.ToolKind, command: ev.Command, path: ev.FilePath}
	}
	parsed.sink(ev)
}

func handleACPPlanUpdate(u *acpSessionUpdate, parsed *parsedTurnRequest) {
	steps := make([]PlanStepEvent, 0, len(u.Entries))
	objective := ""
	for idx, entry := range u.Entries {
		title := parsed.scrub(entry.Content)
		status := firstNonEmpty(entry.Status, "pending")
		steps = append(steps, PlanStepEvent{
			ID:     parseACPPlanStepID(entry.ID, idx),
			Title:  title,
			Status: status,
		})
		if objective == "" || status == toolStatusInProgress {
			objective = title
		}
	}
	ev := parsed.baseEvent(EventPlanUpdated)
	ev.PlanObjective = objective
	ev.PlanSteps = steps
	parsed.sink(ev)
}

func (p *parsedTurnRequest) coordinatorDispatch(call *acpPermToolCall) bool {
	if call == nil || call.Kind != "execute" || call.Name != "call_mcp_tool" || !bytes.Equal(call.RawInput, call.Args) {
		return false
	}
	var input struct {
		ServerName, ToolName string
		Arguments            map[string]json.RawMessage
	}
	if json.Unmarshal(call.RawInput, &input) != nil || input.ServerName != "solir-coordinator" || input.ToolName != "project_dispatch_thread" || len(input.Arguments) == 0 {
		return false
	}
	return p.hasCoordinatorServer(input.ServerName)
}

func (p *parsedTurnRequest) hasCoordinatorServer(name string) bool {
	spec := p.execSpecBase
	if p.toolID != "agy" || !p.readOnly || spec.CoordinatorBinary == "" || spec.CoordinatorSocket == "" || p.sessionID == "" {
		return false
	}
	for _, server := range p.mcpServers {
		if server.Name == name && server.Command == spec.CoordinatorBinary && len(server.Args) == 7 && server.Args[4] != "" {
			return slices.Equal(server.Args, []string{"coordinator-mcp", "--socket", spec.CoordinatorSocket, "--project-id", server.Args[4], "--session-id", p.sessionID})
		}
	}
	return false
}

func handleACPPermissionRequest(env jsonRPCEnvelope, sess *acpActiveSession, parsed *parsedTurnRequest, state *acpTurnState) {
	var p acpPermissionParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		sess.worker.rejectReverseRequest(env.ID)
		return
	}
	toolCallID, title, kind, scope := extractACPPermFields(parsed.toolID, p)
	if previous, ok := state.startedTools[toolCallID]; ok {
		title = firstNonEmpty(title, previous.command, previous.title)
		scope = firstNonEmpty(scope, previous.path)
		if kind == "" || kind == "permission" {
			kind = previous.kind
		}
	}
	if kind == "command" {
		kind = "command_execution"
	}
	prompt := &ApprovalPrompt{
		CoordinatorDispatch: parsed.coordinatorDispatch(p.ToolCall),
		Kind:                firstNonEmpty(kind, "permission"),
		Target:              parsed.scrub(title),
		ImpactScope:         parsed.scrub(scope),
	}
	sess.askApproval(env, parsed, prompt, func(decision string) any {
		return map[string]any{"outcome": acpPermissionOutcome(parsed.toolID, decision, p.Options)}
	})
}

func extractACPPermFields(tool string, p acpPermissionParams) (string, string, string, string) {
	call := p.ToolCall
	if call == nil {
		return "", "", "permission", p.Scope
	}
	cmd, path := acpToolInput(call.RawInput)
	locs := extractACPLocationPaths(call.Locations)
	scope := firstNonEmpty(p.Scope, strings.Join(locs, ", "), path)
	if tool == "qwen" && qwenExitPlan(p.Options) {
		text, _ := parseACPUpdateContent(call.Content)
		return call.ToolCallID, firstNonEmpty(text, call.Title), "exit_plan", "Exit plan mode and manually approve edits"
	}
	title := firstNonEmpty(cmd, call.Title, path)
	if !usesStandardACPOptions(tool) {
		title = firstNonEmpty(call.Title, cmd, path)
	}
	return call.ToolCallID, title, call.Kind, scope
}

func handleACPPromptDone(
	rep rpcReply,
	parsed *parsedTurnRequest,
	state *acpTurnState,
) (TurnResult, error) {
	if rep.err != nil {
		clean := parsed.scrub(rep.err.Error())
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = clean
		parsed.sink(ev)
		extra := ""
		var rpcErr *jsonRPCError
		if errors.As(rep.err, &rpcErr) && len(rpcErr.Data) > 0 {
			extra = parsed.scrub(string(rpcErr.Data))
		}
		if rl := ClassifyRateLimitText(parsed.toolID, clean+" "+extra); rl != nil {
			rl.RawMessage = clean
			return state.buildResult(), rl
		}
		return state.buildResult(), rep.err
	}
	if err := applyACPPromptResult(rep.result, parsed, state); err != nil {
		return state.buildResult(), err
	}
	finalRes := state.buildResult()
	ev := parsed.completedEvent(finalRes)
	ev.ContextWindow = finalRes.ContextWindow
	parsed.sink(ev)
	return finalRes, nil
}

func applyACPPromptResult(raw json.RawMessage, parsed *parsedTurnRequest, state *acpTurnState) error {
	var res acpPromptResult
	if err := json.Unmarshal(raw, &res); err != nil {
		return errors.New("invalid ACP prompt response")
	}
	if res.StopReason == "cancelled" || res.StopReason == "canceled" {
		return context.Canceled
	}
	if res.Model != "" {
		state.model = res.Model
	}
	if state.text.Len() == 0 && res.Text != "" {
		state.text.WriteString(parsed.scrub(res.Text))
	}
	applyACPUsage(res.Usage, state)
	return nil
}

func extractACPUpdateText(u *acpSessionUpdate) string {
	text, _ := parseACPUpdateContent(u.Content)
	if text != "" {
		return text
	}
	return u.Text
}

func applyACPUsage(usage *acpUsageBody, state *acpTurnState) {
	if usage == nil {
		return
	}
	if usage.InputTokens > 0 {
		state.inputTokens = usage.InputTokens
	}
	if usage.OutputTokens > 0 {
		state.outputTokens = usage.OutputTokens
	}
	if readTok := max(usage.CacheReadTokens, usage.CachedReadTokens); readTok > 0 {
		state.cacheReadTokens = readTok
	}
	if writeTok := max(usage.CacheWriteTokens, usage.CachedWriteTokens); writeTok > 0 {
		state.cacheWriteTokens = writeTok
	}
	if usage.ContextWindow > 0 {
		state.contextWindow = usage.ContextWindow
	}
	if usage.CostUSD > 0 {
		state.costUSD = usage.CostUSD
	}
}
