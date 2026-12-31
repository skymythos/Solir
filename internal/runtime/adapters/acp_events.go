package adapters

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

func extractACPSessionID(raw json.RawMessage) string {
	var hdr acpSessionHeader
	if err := json.Unmarshal(raw, &hdr); err != nil {
		return ""
	}
	return strings.TrimSpace(hdr.SessionID)
}

func handleACPEnvelope(
	env agentio.Envelope,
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
	case acpUpdateAgentMessageChunk, acpUpdateAgentThoughtChunk:
		handleACPChunk(u, parsed, state)
	case acpUpdateToolCall, acpUpdateToolCallUpdate:
		handleACPToolUpdate(u, parsed, state)
	case acpUpdatePlan:
		handleACPPlanUpdate(u, parsed)
	case acpUpdateUsageUpdate:
		applyACPUsageUpdate(u, parsed, state)
	}
}

func handleACPChunk(u *acpSessionUpdate, parsed *parsedTurnRequest, state *acpTurnState) {
	text, _ := parseACPUpdateContent(u.Content)
	chunk := cmp.Or(text, u.Text)
	if chunk == "" {
		return
	}
	clean := parsed.scrub(chunk)
	if u.SessionUpdate == acpUpdateAgentThoughtChunk {
		state.emitDelta(parsed, EventThinkingDelta, clean)
		return
	}
	state.text.WriteString(clean)
	state.emitDelta(parsed, EventTextDelta, clean)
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
	cmdText, filePath, verified := parsed.acpToolInput(u.RawInput)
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
		state.startedTools[u.ToolCallID] = previous.withUpdate(ev, u.RawInput, verified)
	}
	parsed.sink(ev)
}

func (previous acpToolSummary) withUpdate(ev CanonicalEvent, input json.RawMessage, verified bool) acpToolSummary {
	if len(input) == 0 {
		verified = previous.verifiedCommand
	}
	return acpToolSummary{
		title: ev.Title, kind: ev.ToolKind, command: ev.Command, path: ev.FilePath,
		verifiedCommand: verified && ev.ToolKind == "command",
	}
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

func (p *parsedTurnRequest) acpDispatchProject(call *acpPermToolCall) string {
	if p.toolID != "agy" || call == nil || call.Kind != "execute" || call.Name != "call_mcp_tool" || !bytes.Equal(call.RawInput, call.Args) {
		return ""
	}
	var input struct {
		ServerName, ToolName string
		Arguments            map[string]any
	}
	if json.Unmarshal(call.RawInput, &input) != nil || input.ServerName != "solir-coordinator" || input.ToolName != "project_dispatch_thread" || !mcpwire.HasDispatchPrompt(input.Arguments) {
		return ""
	}
	return p.coordinatorProject()
}

func handleACPPermissionRequest(env agentio.Envelope, sess *acpActiveSession, parsed *parsedTurnRequest, state *acpTurnState) {
	var p acpPermissionParams
	if err := json.Unmarshal(env.Params, &p); err != nil {
		sess.worker.rejectReverseRequest(env.ID)
		return
	}
	prompt := parsed.acpPermissionPrompt(p, state)
	sess.askApproval(env, parsed, prompt, func(decision string) any {
		return map[string]any{"outcome": acpPermissionOutcome(parsed.toolID, decision, p.Options)}
	})
}

func (parsed *parsedTurnRequest) acpPermissionPrompt(p acpPermissionParams, state *acpTurnState) *ApprovalPrompt {
	call := p.ToolCall
	if call == nil {
		return &ApprovalPrompt{Kind: "permission", ImpactScope: parsed.scrub(p.Scope)}
	}
	if parsed.toolID == "qwen" && qwenExitPlan(p.Options) {
		text, _ := parseACPUpdateContent(call.Content)
		return &ApprovalPrompt{Kind: "exit_plan", Target: parsed.scrub(firstNonEmpty(text, call.Title)), ImpactScope: "Exit plan mode and manually approve edits"}
	}
	previous := state.startedTools[call.ToolCallID]
	kind := previous.approvalKind(call.Kind)
	cmd, path, verified := parsed.acpPermissionInput(call, previous)
	locs := extractACPLocationPaths(call.Locations)
	scope := firstNonEmpty(p.Scope, strings.Join(locs, ", "), path, previous.path)
	title := firstNonEmpty(cmd, call.Title, path, previous.command, previous.title)
	if parsed.toolID != "agy" && !usesStandardACPOptions(parsed.toolID) {
		title = firstNonEmpty(call.Title, title)
	}
	prompt := &ApprovalPrompt{
		CoordinatorDispatch: parsed.coordinatorDispatch(p.ToolCall),
		CoordinatorProject:  parsed.acpDispatchProject(call),
		Kind:                kind,
		Target:              parsed.scrub(title),
		ImpactScope:         parsed.scrub(scope),
	}
	if !parsed.canVerifyACPInput(p) {
		return prompt
	}
	if path != "" || len(locs) != 0 {
		prompt.VerifiedPath = parsed.singlePermissionPath(append(locs, path, scope)...)
	}
	prompt.VerifiedCommand = verified && (kind == "execute" || kind == "command_execution")
	return prompt
}

func (previous acpToolSummary) approvalKind(kind string) string {
	if kind == "" || kind == "permission" {
		kind = firstNonEmpty(previous.kind, "permission")
	}
	if kind == "command" {
		return "command_execution"
	}
	return kind
}

func (parsed *parsedTurnRequest) acpPermissionInput(call *acpPermToolCall, previous acpToolSummary) (string, string, bool) {
	cmd, path, verified := parsed.acpToolInput(call.RawInput)
	if parsed.toolID == "agy" && len(call.RawInput) == 0 && len(call.Args) == 0 {
		cmd = previous.command
		verified = previous.verifiedCommand
	}
	return cmd, path, verified && (call.Name == "" || call.Name == "run_command")
}

func (parsed *parsedTurnRequest) canVerifyACPInput(p acpPermissionParams) bool {
	call := p.ToolCall
	return parsed.toolID == "agy" && acpPermissionChoice(parsed.toolID, "accept", p.Options) != "" && (len(call.Args) == 0 || bytes.Equal(call.RawInput, call.Args))
}

func handleACPPromptDone(
	rep agentio.Reply,
	parsed *parsedTurnRequest,
	state *acpTurnState,
) (TurnResult, error) {
	if rep.Err != nil {
		clean := parsed.scrub(rep.Err.Error())
		parsed.emitError(clean)
		extra := ""
		var rpcErr *agentio.RPCError
		if errors.As(rep.Err, &rpcErr) && len(rpcErr.Data) > 0 {
			extra = parsed.scrub(string(rpcErr.Data))
		}
		if rl := ClassifyRateLimitText(parsed.toolID, clean+" "+extra); rl != nil {
			rl.RawMessage = clean
			return state.buildResult(), rl
		}
		return state.buildResult(), rep.Err
	}
	if err := applyACPPromptResult(rep.Result, parsed, state); err != nil {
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
		if !isAutoOrEmptyModel(parsed.model) && res.Model != parsed.model {
			return fmt.Errorf("%w: agent answered with a different model", ErrSessionConfiguration)
		}
	}
	if state.text.Len() == 0 && res.Text != "" {
		state.text.WriteString(parsed.scrub(res.Text))
	}
	applyACPUsage(res.Usage, state)
	return nil
}

func applyACPUsage(usage *acpUsageBody, state *acpTurnState) {
	if usage == nil {
		return
	}
	state.contextWindow = positiveOr(usage.ContextWindow, state.contextWindow)
	usage.apply(state)
}

func (u *acpUsageCounts) apply(state *acpTurnState) {
	state.updateTokens(u.InputTokens, u.OutputTokens, max(u.CacheReadTokens, u.CachedReadTokens), max(u.CacheWriteTokens, u.CachedWriteTokens))
	state.costUSD = positiveOr(u.CostUSD, state.costUSD)
}
