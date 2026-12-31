package adapters

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

type codexCommandAction struct {
	Type    string `json:"type"`
	Command string `json:"command"`
	Name    string `json:"name"`
	Path    string `json:"path"`
	Query   string `json:"query"`
}

type codexFileChangeEntry struct {
	Path string          `json:"path"`
	Kind json.RawMessage `json:"kind"`
	Diff string          `json:"diff"`
}

type codexCollabAgentState struct {
	Status  string `json:"status"`
	Message string `json:"message"`
}

type codexItemPayload struct {
	Action           json.RawMessage                  `json:"action"`
	Results          []json.RawMessage                `json:"results"`
	AppContext       mcpwire.Metadata                 `json:"appContext"`
	AppUI            mcpwire.Metadata                 `json:"mcpAppUi"`
	ResourceURI      string                           `json:"mcpAppResourceUri"`
	Environment      string                           `json:"environmentId"`
	Arguments        json.RawMessage                  `json:"arguments"`
	FileID           string                           `json:"fileId"`
	Failure          *struct{}                        `json:"failure"`
	SavedPath        string                           `json:"savedPath"`
	RevisedPrompt    string                           `json:"revisedPrompt"`
	ID               string                           `json:"id"`
	Type             string                           `json:"type"`
	Phase            string                           `json:"phase"`
	Command          string                           `json:"command"`
	Cwd              string                           `json:"cwd"`
	Tool             string                           `json:"tool"`
	Server           string                           `json:"server"`
	Query            string                           `json:"query"`
	Prompt           string                           `json:"prompt"`
	Text             string                           `json:"text"`
	Status           string                           `json:"status"`
	ExitCode         *int32                           `json:"exitCode"`
	DurationMs       int64                            `json:"durationMs"`
	AggregatedOutput string                           `json:"aggregatedOutput"`
	CommandActions   []codexCommandAction             `json:"commandActions"`
	Changes          []codexFileChangeEntry           `json:"changes"`
	Result           json.RawMessage                  `json:"result"`
	Error            *codexErrorMessage               `json:"error"`
	AgentsStates     map[string]codexCollabAgentState `json:"agentsStates"`
}

type codexErrorMessage struct {
	Message string `json:"message"`
}

type codexItemParams struct {
	TurnID   string            `json:"turnId"`
	ThreadID string            `json:"threadId"`
	Item     *codexItemPayload `json:"item"`
}

func handleCodexItemEvent(method string, raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p codexItemParams
	if err := json.Unmarshal(raw, &p); err != nil || p.Item == nil {
		return
	}
	if p.Item.Type == "imageGeneration" {
		if state.images.matches(p.ThreadID, p.TurnID) {
			handleGeneratedImage(method, p.Item, parsed, state)
		}
		return
	}
	state.handleItem(method, p.Item, parsed)
}

func (state *codexTurnState) handleItem(method string, item *codexItemPayload, parsed *parsedTurnRequest) {
	if method == codexItemStarted {
		state.recordItemStart(item.ID, item.Phase)
	}
	switch item.Type {
	case "agentMessage":
		handleCodexAgentMessageItem(method, item, parsed, state)
	case "commandExecution":
		handleCodexCommandItem(method, item, parsed, state)
	case "fileChange":
		handleCodexFileChangeItem(method, item, parsed, state)
	case "mcpToolCall":
		handleCodexMCPItem(method, item, parsed, state)
	case "webSearch":
		handleCodexWebSearchItem(method, item, parsed, state)
	case "collabAgentToolCall":
		handleCodexCollabAgentItem(method, item, parsed, state)
	case "contextCompaction":
		handleCodexCompactionItem(method, item, parsed)
	case "plan":
		handleCodexPlanItem(method, item, parsed, state)
	}
}

func handleCodexAgentMessageItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	if method == codexItemCompleted && item.Phase != "" && item.ID != "" {
		meta := state.itemState(item.ID)
		meta.phase = firstNonEmpty(item.Phase, meta.phase)
	}
	if method != codexItemCompleted || item.Text == "" || state.hasStreamedItem(item.ID) {
		return
	}
	state.emitMessage(parsed, item.ID, item.Text, item.Phase)
}

func (s *codexTurnState) toolEvent(method string, item *codexItemPayload, p *parsedTurnRequest, kind, title string) CanonicalEvent {
	ev := p.baseEvent(EventToolCall)
	ev.BlockID = item.ID
	ev.Title = title
	ev.ToolKind = kind
	ev.ToolStatus = toolStatusRunning
	if method == codexItemStarted {
		return ev
	}
	ev.Kind = EventToolCompleted
	ev.DurationMs = s.resolveDurationMs(item.ID, item.DurationMs)
	var exitCode *int32
	if item.Type == "commandExecution" && item.ExitCode != nil {
		exitCode = item.ExitCode
		ev.ExitCode = *exitCode
		ev.HasExitCode = true
	}
	ev.ToolStatus, ev.IsError = normalizeCodexToolStatus(item.Status, exitCode)
	return ev
}

func handleCodexCommandItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	kind, path, query := classifyCodexCommandActions(item.CommandActions)
	command := parsed.scrub(strings.TrimSpace(item.Command))
	path = parsed.scrub(strings.TrimSpace(path))
	title := codexCommandTitle(kind, path, parsed.scrub(query), command)
	ev := state.toolEvent(method, item, parsed, kind, title)
	ev.Command = command
	ev.Cwd = parsed.scrub(strings.TrimSpace(item.Cwd))
	ev.FilePath = path
	if ev.Kind == EventToolCompleted {
		ev.Text = parsed.scrub(item.AggregatedOutput)
	}
	parsed.sink(ev)
}

func (state *codexTurnState) recordFileTargets(item *codexItemPayload, parsed *parsedTurnRequest) {
	if item.ID == "" {
		return
	}
	paths := make([]string, 0, len(item.Changes))
	for _, change := range item.Changes {
		path := change.Path
		if rel, err := filepath.Rel(parsed.workDir, path); err == nil && filepath.IsLocal(rel) && filepath.Join(parsed.workDir, rel) == path {
			path = rel
		}
		paths = append(paths, parsed.scrub(path))
	}
	meta := state.itemState(item.ID)
	meta.fileTargets = strings.Join(paths, "\n")
	meta.verifiedPath = ""
	if len(item.Changes) == 1 {
		meta.verifiedPath = parsed.singlePermissionPath(item.Changes[0].Path)
	}
}

func handleCodexFileChangeItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	if method == codexItemStarted {
		firstPath := ""
		if len(item.Changes) > 0 {
			firstPath = parsed.scrub(strings.TrimSpace(item.Changes[0].Path))
			state.recordFileTargets(item, parsed)
		}
		ev := state.toolEvent(method, item, parsed, "file_change", firstNonEmpty(filepath.Base(firstPath), "File changes"))
		ev.FilePath = firstPath
		parsed.sink(ev)
		return
	}
	state.itemState(item.ID).fileTargets = ""
	state.itemState(item.ID).verifiedPath = ""
	if len(item.Changes) == 0 {
		parsed.sink(state.toolEvent(method, item, parsed, "file_change", "File changes"))
		return
	}
	status, isErr := normalizeCodexToolStatus(item.Status, nil)
	for idx, ch := range item.Changes {
		cleanPath := parsed.scrub(strings.TrimSpace(ch.Path))
		verb := parseCodexPatchKind(ch.Kind)
		cleanDiff := parsed.scrub(ch.Diff)
		added, deleted := countUnifiedDiffLines(cleanDiff)
		blockID := item.ID
		if idx > 0 {
			blockID = fmt.Sprintf("%s-%d", item.ID, idx)
		}
		ev := parsed.baseEvent(EventDiff)
		ev.BlockID = blockID
		ev.Title = codexFileChangeTitle(verb, cleanPath)
		ev.ToolKind = verb
		ev.ToolStatus = status
		ev.FilePath = cleanPath
		ev.AddedLines = added
		ev.DeletedLines = deleted
		ev.DurationMs = state.resolveDurationMs(item.ID, item.DurationMs)
		ev.IsError = isErr
		ev.Text = cleanDiff
		parsed.sink(ev)
	}
}

func handleCodexMCPItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	title := strings.TrimSpace(item.Tool)
	if srv := strings.TrimSpace(item.Server); srv != "" && title != "" {
		title = srv + "/" + title
	}
	title = displayValue(firstNonEmpty(title, "mcpToolCall"), 256, parsed.scrub)
	state.mcp.Finish(item.ID)
	if method == codexItemStarted && item.Environment == "" {
		state.mcp.Start(item.ID, item.Server, item.Tool, item.Arguments)
	}
	ev := state.toolEvent(method, item, parsed, "mcp", title)
	ev.Text = toolInput(item.Arguments, parsed.scrub)
	if ev.Kind == EventToolCompleted {
		body, failed := toolResult(item.Result, parsed.scrub)
		if item.Error != nil && strings.TrimSpace(item.Error.Message) != "" {
			failed = true
			body = parsed.scrub(item.Error.Message)
		}
		if failed {
			ev.IsError = true
			ev.ToolStatus = toolStatusFailed
		}
		ev.Text = strings.TrimSpace(ev.Text + "\n\n" + body)
		attachApp(&ev, item, parsed)
	}
	parsed.sink(ev)
}

func handleCodexWebSearchItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	query, details := webDetails(item, parsed.scrub)
	ev := state.toolEvent(method, item, parsed, "web_search", firstNonEmpty(query, "Web search"))
	ev.Text = details
	ev.Command = query
	parsed.sink(ev)
}

func handleCodexCollabAgentItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	status := toolStatusRunning
	if method == codexItemCompleted {
		normalized, isErr := normalizeCodexToolStatus(item.Status, nil)
		status = normalized
		if isErr {
			status = toolStatusFailed
		}
	}
	promptText := parsed.scrub(strings.TrimSpace(item.Prompt))
	var outputText string
	summary := promptText
	for _, st := range item.AgentsStates {
		if msg := strings.TrimSpace(st.Message); msg != "" {
			outputText = parsed.scrub(msg)
			summary = outputText
			break
		}
	}
	sub := &SubagentEvent{
		ID:      firstNonEmpty(item.ID, "codex-subagent"),
		Role:    firstNonEmpty(item.Tool, "subagent"),
		ToolID:  "codex",
		Model:   state.model,
		Status:  status,
		Summary: summary,
		Prompt:  promptText,
		Output:  outputText,
	}
	ev := parsed.baseEvent(EventSubagentUpdated)
	ev.BlockID = sub.ID
	ev.Title = sub.Role
	ev.Subagent = sub
	parsed.sink(ev)
}

func handleCodexCompactionItem(method string, item *codexItemPayload, parsed *parsedTurnRequest) {
	if method != codexItemCompleted {
		return
	}
	ev := parsed.baseEvent(EventCompaction)
	ev.BlockID = firstNonEmpty(item.ID, "compaction")
	ev.Title = "Context compacted"
	ev.Text = "Earlier conversation context was compacted to preserve context window."
	parsed.sink(ev)
}

func handleCodexPlanItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	if method != codexItemCompleted || strings.TrimSpace(item.Text) == "" {
		return
	}
	ev := parsed.baseEvent(EventPlanProposed)
	ev.BlockID = firstNonEmpty(item.ID, "plan")
	ev.Title = "Proposed Plan"
	ev.Text = parsed.scrub(item.Text)
	ev.Model = state.model
	parsed.sink(ev)
}

func handleCodexReasoningSummaryPartAdded(raw json.RawMessage, parsed *parsedTurnRequest, state *codexTurnState) {
	var p struct {
		ItemID       string `json:"itemId"`
		SummaryIndex int    `json:"summaryIndex"`
	}
	if err := json.Unmarshal(raw, &p); err != nil || p.SummaryIndex <= 0 {
		return
	}
	ev := parsed.baseEvent(EventThinkingDelta)
	ev.BlockID = p.ItemID
	ev.Text = "\n\n"
	ev.Model = state.model
	parsed.sink(ev)
}

func (s *codexTurnState) itemState(id string) *codexItemState {
	if id == "" {
		return &codexItemState{}
	}
	if s.items == nil {
		s.items = make(map[string]*codexItemState)
	}
	if s.items[id] == nil {
		s.items[id] = &codexItemState{}
	}
	return s.items[id]
}

func (s *codexTurnState) recordItemStart(id, phase string) {
	meta := s.itemState(id)
	meta.started = time.Now()
	meta.phase = firstNonEmpty(phase, meta.phase)
}

func (s *codexTurnState) hasStreamedItem(id string) bool {
	if id == "" {
		return s.text.Len() > 0
	}
	return s.itemState(id).streamed
}

func (s *codexTurnState) appendTurnText(itemID, clean string) {
	if itemID != "" {
		s.itemState(itemID).streamed = true
		if s.lastMessageItemID != "" && itemID != s.lastMessageItemID && s.text.Len() > 0 {
			s.text.WriteString("\n\n")
		}
		s.lastMessageItemID = itemID
	}
	s.text.WriteString(clean)
}

func (s *codexTurnState) resolveDurationMs(itemID string, reported int64) int64 {
	if reported > 0 {
		return reported
	}
	started := s.itemState(itemID).started
	if started.IsZero() {
		return 0
	}
	return max(time.Since(started).Milliseconds(), 1)
}
