package adapters

import (
	"encoding/json"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type claudePendingTool struct {
	input     json.RawMessage
	diff      *CanonicalEvent
	title     string
	toolKind  string
	command   string
	filePath  string
	startedAt time.Time
}

func handleClaudeToolUse(block claudeContentBlock, parsed *parsedTurnRequest, state *claudeTurnState) {
	switch block.Name {
	case "TodoWrite":
		handleClaudeTodoWrite(block, parsed)
	case "Task", "Agent":
		handleClaudeTaskTool(block, parsed, state)
	default:
		toolKind, command, filePath, title := classifyClaudeToolUse(block.Name, claudeToolParams(block.Input), parsed.scrub)
		diff := claudeSynthesizedDiff(block, parsed, state)
		if block.ID != "" {
			state.pendingTools[block.ID] = claudePendingTool{
				diff:     diff,
				title:    title,
				toolKind: toolKind, input: block.Input,
				command:   command,
				filePath:  filePath,
				startedAt: time.Now(),
			}
		}
		ev := parsed.baseEvent(EventToolCall)
		ev.BlockID = block.ID
		ev.Title = title
		ev.ToolKind = toolKind
		ev.ToolStatus = "running"
		ev.Command = command
		ev.FilePath = filePath
		ev.Text = parsed.scrub(string(block.Input))
		if diff != nil {
			ev.Text = diff.Text
			ev.ToolStatus = "proposed"
		}
		ev.Model = state.model
		parsed.sink(ev)
	}
}

func claudeToolParams(rawInput json.RawMessage) map[string]any {
	var params map[string]any
	if err := json.Unmarshal(rawInput, &params); err != nil {
		return nil
	}
	return params
}

func classifyClaudeToolUse(name string, params map[string]any, scrub func(string) string) (string, string, string, string) {
	cmd := scrub(claudeParamString(params, "command", "query", "pattern", "url"))
	filePath := scrub(claudeParamString(params, "file_path", "path"))
	lower := strings.ToLower(strings.TrimSpace(name))
	switch lower {
	case "read", "notebookread":
		return "read", cmd, filePath, firstNonEmpty(filepath.Base(filePath), name)
	case "glob", "ls":
		return "list", cmd, filePath, firstNonEmpty(filePath, cmd, name)
	case "grep", "search":
		return "search", cmd, filePath, firstNonEmpty(cmd, filePath, name)
	case "bash":
		return "command", cmd, filePath, firstNonEmpty(cmd, name)
	case "edit", "write", "multiedit", "notebookedit":
		return "file_change", cmd, filePath, firstNonEmpty(filepath.Base(filePath), name)
	case "websearch", "webfetch":
		return "web_search", cmd, filePath, firstNonEmpty(cmd, name)
	}
	if strings.HasPrefix(lower, "mcp__") {
		return "mcp", cmd, filePath, name
	}
	return "tool", cmd, filePath, name
}

func claudeParamString(params map[string]any, keys ...string) string {
	for _, key := range keys {
		raw, ok := params[key]
		if !ok {
			continue
		}
		val, ok := raw.(string)
		if ok && strings.TrimSpace(val) != "" {
			return strings.TrimSpace(val)
		}
	}
	return ""
}

func handleClaudeTodoWrite(block claudeContentBlock, parsed *parsedTurnRequest) {
	var input claudeTodoInput
	if err := json.Unmarshal(block.Input, &input); err != nil {
		return
	}
	steps := make([]PlanStepEvent, 0, len(input.Todos))
	objective := ""
	for idx, item := range input.Todos {
		id := firstNonEmpty(item.ID, strconv.Itoa(idx+1))
		title := parsed.scrub(firstNonEmpty(item.Content, item.ActiveForm))
		status := firstNonEmpty(item.Status, "pending")
		steps = append(steps, PlanStepEvent{
			ID:     id,
			Title:  title,
			Status: status,
		})
		if objective == "" || status == toolStatusInProgress {
			objective = title
		}
	}
	ev := parsed.baseEvent(EventPlanUpdated)
	ev.BlockID = block.ID
	ev.Title = block.Name
	ev.PlanObjective = objective
	ev.PlanSteps = steps
	parsed.sink(ev)
}

func handleClaudeTaskTool(block claudeContentBlock, parsed *parsedTurnRequest, state *claudeTurnState) {
	var input claudeTaskInput
	if err := json.Unmarshal(block.Input, &input); err != nil {
		return
	}
	sub := SubagentEvent{
		ID:              firstNonEmpty(block.ID, "task"),
		Role:            firstNonEmpty(input.SubagentType, "subagent"),
		ToolID:          parsed.toolID,
		Model:           firstNonEmpty(input.Model, state.model),
		Status:          toolStatusRunning,
		Summary:         parsed.scrub(firstNonEmpty(input.Description, input.Prompt)),
		Prompt:          parsed.scrub(input.Prompt),
		StartedAtUnixMs: time.Now().UTC().UnixMilli(),
	}
	state.subagents[sub.ID] = sub
	copySub := sub
	ev := parsed.baseEvent(EventSubagentUpdated)
	ev.BlockID = sub.ID
	ev.Title = sub.Role
	ev.Subagent = &copySub
	parsed.sink(ev)
}

func handleClaudeUserToolResults(msg *claudeMessage, parsed *parsedTurnRequest, state *claudeTurnState) {
	if msg == nil {
		return
	}
	for _, block := range msg.Content {
		if block.Type != "tool_result" {
			continue
		}
		if sub, ok := state.subagents[block.ToolUseID]; ok {
			emitClaudeSubagentResult(block, sub, parsed, state)
			continue
		}
		if pending, ok := state.pendingTools[block.ToolUseID]; ok {
			emitClaudeToolCompleted(block, pending, parsed, state)
		}
	}
}

func emitClaudeSubagentResult(block claudeContentBlock, sub SubagentEvent, parsed *parsedTurnRequest, state *claudeTurnState) {
	sub.Status = toolStatusCompleted
	if block.IsError {
		sub.Status = toolStatusFailed
	}
	if summary := extractClaudeToolResultSummary(block.Content); summary != "" {
		scrubbed := parsed.scrub(summary)
		sub.Summary = scrubbed
		sub.Output = scrubbed
	}
	if sub.StartedAtUnixMs > 0 {
		sub.DurationMs = max(time.Now().UTC().UnixMilli()-sub.StartedAtUnixMs, 1)
	}
	state.subagents[block.ToolUseID] = sub
	copySub := sub
	ev := parsed.baseEvent(EventSubagentUpdated)
	ev.BlockID = sub.ID
	ev.Title = sub.Role
	ev.Subagent = &copySub
	parsed.sink(ev)
}

func emitClaudeToolCompleted(block claudeContentBlock, pending claudePendingTool, parsed *parsedTurnRequest, state *claudeTurnState) {
	delete(state.pendingTools, block.ToolUseID)
	if pending.diff != nil && !block.IsError {
		pending.diff.DurationMs = max(time.Since(pending.startedAt).Milliseconds(), 1)
		parsed.sink(*pending.diff)
		return
	}
	status := toolStatusCompleted
	if block.IsError {
		status = toolStatusFailed
	}
	ev := parsed.baseEvent(EventToolCompleted)
	ev.BlockID = block.ToolUseID
	ev.Title = pending.title
	ev.ToolKind = pending.toolKind
	ev.ToolStatus = status
	ev.Command = pending.command
	ev.FilePath = pending.filePath
	ev.IsError = block.IsError
	ev.DurationMs = max(time.Since(pending.startedAt).Milliseconds(), 1)
	ev.Text = parsed.scrub(extractClaudeToolResultSummary(block.Content))
	if ev.ToolKind == "mcp" {
		parsed.attachEmbeddedApp(&ev, pending.input, block.Content)
	}
	ev.Model = state.model
	parsed.sink(ev)
}

func extractClaudeToolResultSummary(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var asString string
	if err := json.Unmarshal(raw, &asString); err == nil {
		return strings.TrimSpace(asString)
	}
	var blocks []struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &blocks); err != nil {
		return ""
	}
	parts := make([]string, 0, len(blocks))
	for _, b := range blocks {
		if trimmed := strings.TrimSpace(b.Text); trimmed != "" {
			parts = append(parts, trimmed)
		}
	}
	return strings.Join(parts, "\n")
}
