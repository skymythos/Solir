package adapters

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"time"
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
	AppContext       appMetadata                      `json:"appContext"`
	AppUI            appMetadata                      `json:"mcpAppUi"`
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
	item := p.Item
	if item.Type == "imageGeneration" {
		if state.images.matches(p.ThreadID, p.TurnID) {
			handleGeneratedImage(method, item, parsed, state)
		}
		return
	}
	if method == "item/started" && item.ID != "" {
		state.recordItemStart(item.ID, item.Phase)
	}
	switch item.Type {
	case "agentMessage":
		handleCodexAgentMessageItem(method, item, parsed, state)
	case "commandExecution":
		handleCodexCommandItem(method, item, parsed, state)
	case "fileChange":
		handleCodexFileChangeItem(method, item, parsed, state)
	default:
		handleCodexAuxItem(method, item, parsed, state)
	}
}

func handleCodexAuxItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	switch item.Type {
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
	if item.Phase != "" && item.ID != "" {
		state.setItemPhase(item.ID, item.Phase)
	}
	if method != "item/completed" || item.Text == "" || state.hasStreamedItem(item.ID) {
		return
	}
	clean := parsed.scrub(item.Text)
	state.appendTurnText(item.ID, clean)
	ev := parsed.baseEvent(EventTextDelta)
	ev.BlockID = item.ID
	ev.Phase = state.itemPhase(item.ID, item.Phase)
	ev.Text = clean
	ev.Model = state.model
	parsed.sink(ev)
}

func handleCodexCommandItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	toolKind, firstPath, firstQuery := classifyCodexCommandActions(item.CommandActions)
	cleanCmd := parsed.scrub(strings.TrimSpace(item.Command))
	cleanCwd := parsed.scrub(strings.TrimSpace(item.Cwd))
	cleanPath := parsed.scrub(strings.TrimSpace(firstPath))
	title := codexCommandTitle(toolKind, cleanPath, parsed.scrub(firstQuery), cleanCmd)
	if method == "item/started" {
		ev := parsed.baseEvent(EventToolCall)
		ev.BlockID = item.ID
		ev.Title = title
		ev.ToolKind = toolKind
		ev.ToolStatus = "running"
		ev.Command = cleanCmd
		ev.Cwd = cleanCwd
		ev.FilePath = cleanPath
		ev.Text = ""
		parsed.sink(ev)
		return
	}
	status, isErr := normalizeCodexToolStatus(item.Status, item.ExitCode)
	ev := parsed.baseEvent(EventToolCompleted)
	ev.BlockID = item.ID
	ev.Title = title
	ev.ToolKind = toolKind
	ev.ToolStatus = status
	ev.Command = cleanCmd
	ev.Cwd = cleanCwd
	ev.FilePath = cleanPath
	ev.DurationMs = state.resolveDurationMs(item.ID, item.DurationMs)
	ev.IsError = isErr
	ev.Text = parsed.scrub(item.AggregatedOutput)
	if item.ExitCode != nil {
		ev.ExitCode = *item.ExitCode
		ev.HasExitCode = true
	}
	parsed.sink(ev)
}

func (state *codexTurnState) recordFileTargets(item *codexItemPayload, parsed *parsedTurnRequest) {
	if item.ID == "" {
		return
	}
	if state.fileTargets == nil {
		state.fileTargets = make(map[string]string)
	}
	paths := make([]string, 0, len(item.Changes))
	for _, change := range item.Changes {
		path := change.Path
		if rel, err := filepath.Rel(parsed.workDir, path); err == nil && filepath.IsLocal(rel) && filepath.Join(parsed.workDir, rel) == path {
			path = rel
		}
		paths = append(paths, parsed.scrub(path))
	}
	state.fileTargets[item.ID] = strings.Join(paths, "\n")
}

func handleCodexFileChangeItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	if method == "item/started" {
		firstPath := ""
		if len(item.Changes) > 0 {
			firstPath = parsed.scrub(strings.TrimSpace(item.Changes[0].Path))
			state.recordFileTargets(item, parsed)
		}
		ev := parsed.baseEvent(EventToolCall)
		ev.BlockID = item.ID
		ev.Title = firstNonEmpty(filepath.Base(firstPath), "File changes")
		ev.ToolKind = "file_change"
		ev.ToolStatus = "running"
		ev.FilePath = firstPath
		parsed.sink(ev)
		return
	}
	delete(state.fileTargets, item.ID)
	status, isErr := normalizeCodexToolStatus(item.Status, nil)
	if len(item.Changes) == 0 {
		ev := parsed.baseEvent(EventToolCompleted)
		ev.BlockID = item.ID
		ev.Title = "File changes"
		ev.ToolKind = "file_change"
		ev.ToolStatus = status
		ev.DurationMs = state.resolveDurationMs(item.ID, item.DurationMs)
		ev.IsError = isErr
		parsed.sink(ev)
		return
	}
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
	input := toolInput(item.Arguments, parsed.scrub)
	if method == "item/started" {
		ev := parsed.baseEvent(EventToolCall)
		ev.BlockID = item.ID
		ev.Title = title
		ev.ToolKind = "mcp"
		ev.Text = input
		ev.ToolStatus = "running"
		parsed.sink(ev)
		return
	}
	status, isErr := normalizeCodexToolStatus(item.Status, nil)
	body, failed := toolResult(item.Result, parsed.scrub)
	if failed {
		isErr = true
		status = "failed"
	}
	if item.Error != nil && strings.TrimSpace(item.Error.Message) != "" {
		isErr = true
		status = "failed"
		body = parsed.scrub(item.Error.Message)
	}
	ev := parsed.baseEvent(EventToolCompleted)
	ev.BlockID = item.ID
	ev.Title = title
	ev.ToolKind = "mcp"
	ev.ToolStatus = status
	ev.DurationMs = state.resolveDurationMs(item.ID, item.DurationMs)
	ev.IsError = isErr
	ev.Text = strings.TrimSpace(input + "\n\n" + body)
	attachApp(&ev, item, parsed)
	parsed.sink(ev)
}

func handleCodexWebSearchItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	query, details := webDetails(item, parsed.scrub)
	title := firstNonEmpty(query, "Web search")
	if method == "item/started" {
		ev := parsed.baseEvent(EventToolCall)
		ev.BlockID = item.ID
		ev.Title = title
		ev.ToolKind = "web_search"
		ev.Text = details
		ev.ToolStatus = "running"
		ev.Command = query
		parsed.sink(ev)
		return
	}
	ev := parsed.baseEvent(EventToolCompleted)
	ev.BlockID = item.ID
	ev.Title = title
	ev.ToolKind = "web_search"
	ev.Text = details
	ev.ToolStatus, ev.IsError = normalizeCodexToolStatus(item.Status, nil)
	ev.Command = query
	ev.DurationMs = state.resolveDurationMs(item.ID, item.DurationMs)
	parsed.sink(ev)
}

func handleCodexCollabAgentItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	status := "running"
	if method == "item/completed" {
		normalized, isErr := normalizeCodexToolStatus(item.Status, nil)
		status = normalized
		if isErr {
			status = "failed"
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
	if method != "item/completed" {
		return
	}
	ev := parsed.baseEvent(EventCompaction)
	ev.BlockID = firstNonEmpty(item.ID, "compaction")
	ev.Title = "Context compacted"
	ev.Text = "Earlier conversation context was compacted to preserve context window."
	parsed.sink(ev)
}

func handleCodexPlanItem(method string, item *codexItemPayload, parsed *parsedTurnRequest, state *codexTurnState) {
	if method != "item/completed" || strings.TrimSpace(item.Text) == "" {
		return
	}
	ev := parsed.baseEvent(EventPlanProposed)
	ev.BlockID = firstNonEmpty(item.ID, "plan")
	ev.Title = "Proposed Plan"
	ev.Text = parsed.scrub(item.Text)
	ev.Model = state.model
	parsed.sink(ev)
}

type codexUserInputOptionPayload struct {
	Label       string `json:"label"`
	Description string `json:"description"`
}

type codexUserInputQuestionPayload struct {
	ID       string                        `json:"id"`
	Header   string                        `json:"header"`
	Question string                        `json:"question"`
	IsOther  bool                          `json:"isOther"`
	IsSecret bool                          `json:"isSecret"`
	Options  []codexUserInputOptionPayload `json:"options"`
}

type codexUserInputParams struct {
	RequestID string                          `json:"requestId"`
	ItemID    string                          `json:"itemId"`
	Questions []codexUserInputQuestionPayload `json:"questions"`
}

func handleCodexUserInputRequest(env jsonRPCEnvelope, turn *codexActiveTurn, parsed *parsedTurnRequest) {
	var p codexUserInputParams
	if err := json.Unmarshal(env.Params, &p); err != nil || len(p.Questions) == 0 {
		return
	}
	reqID := firstNonEmpty(p.RequestID, p.ItemID, normalizeRPCID(env.ID))
	turn.recordUserInput(reqID, env.ID)
	questions := make([]UserInputQuestion, 0, len(p.Questions))
	for _, q := range p.Questions {
		opts := make([]UserInputOption, 0, len(q.Options))
		for _, o := range q.Options {
			opts = append(opts, UserInputOption{
				Label:       parsed.scrub(o.Label),
				Description: parsed.scrub(o.Description),
			})
		}
		questions = append(questions, UserInputQuestion{
			ID:         firstNonEmpty(q.ID, q.Header, "q"),
			Header:     parsed.scrub(q.Header),
			Question:   parsed.scrub(q.Question),
			AllowOther: q.IsOther,
			MaskInput:  q.IsSecret,
			Options:    opts,
		})
	}
	ev := parsed.baseEvent(EventUserInputNeeded)
	ev.BlockID = reqID
	ev.UserInput = &UserInputPrompt{
		RequestID: reqID,
		Questions: questions,
	}
	parsed.sink(ev)
}

func buildCodexUserInputResponsePayload(answers map[string][]string) map[string]any {
	wrapped := make(map[string]map[string][]string, len(answers))
	for qID, vals := range answers {
		cleanVals := make([]string, len(vals))
		copy(cleanVals, vals)
		wrapped[qID] = map[string][]string{"answers": cleanVals}
	}
	return map[string]any{"answers": wrapped}
}

func buildCodexCollaborationMode(raw, model string) *codexCollaborationMode {
	mode := strings.ToLower(strings.TrimSpace(raw))
	if mode != "plan" {
		return nil
	}
	var settings *codexCollaborationSettings
	if m := strings.TrimSpace(model); m != "" {
		settings = &codexCollaborationSettings{Model: m}
	}
	return &codexCollaborationMode{
		Mode:     "plan",
		Settings: settings,
	}
}

func handleCodexToolOutputDelta(raw json.RawMessage, parsed *parsedTurnRequest) {
	var p codexDeltaParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	chunk := firstNonEmptyRaw(p.Delta, p.Text)
	if chunk == "" || strings.TrimSpace(p.ItemID) == "" {
		return
	}
	ev := parsed.baseEvent(EventToolDelta)
	ev.BlockID = p.ItemID
	ev.Text = parsed.scrub(chunk)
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

type codexActionTally struct {
	sawRead    bool
	sawList    bool
	sawSearch  bool
	sawOther   bool
	firstPath  string
	firstQuery string
}

func (t *codexActionTally) add(act codexCommandAction) {
	if t.firstPath == "" && strings.TrimSpace(act.Path) != "" {
		t.firstPath = act.Path
	}
	if t.firstQuery == "" && strings.TrimSpace(act.Query) != "" {
		t.firstQuery = act.Query
	}
	switch strings.ToLower(strings.TrimSpace(act.Type)) {
	case "read":
		t.sawRead = true
	case "listfiles", "list_files":
		t.sawList = true
	case "search":
		t.sawSearch = true
	default:
		t.sawOther = true
	}
}

func (t *codexActionTally) resolveKind() string {
	if t.sawOther {
		return "command"
	}
	if t.sawSearch {
		return "search"
	}
	if t.sawRead && !t.sawList {
		return "read"
	}
	if t.sawList && !t.sawRead {
		return "list"
	}
	return "search"
}

func classifyCodexCommandActions(actions []codexCommandAction) (string, string, string) {
	if len(actions) == 0 {
		return "command", "", ""
	}
	var tally codexActionTally
	for _, act := range actions {
		tally.add(act)
	}
	return tally.resolveKind(), tally.firstPath, tally.firstQuery
}

func codexCommandTitle(toolKind, path, query, command string) string {
	switch toolKind {
	case "read":
		return firstNonEmpty(filepath.Base(path), command, "Read file")
	case "list":
		return firstNonEmpty(path, command, "List files")
	case "search":
		return firstNonEmpty(query, path, command, "Search")
	default:
		return firstNonEmpty(command, "Run command")
	}
}

func codexFileChangeTitle(verb, filePath string) string {
	name := firstNonEmpty(filepath.Base(filePath), filePath, "file")
	switch verb {
	case "create":
		return "Created " + name
	case "delete":
		return "Deleted " + name
	default:
		return "Edited " + name
	}
}

func normalizeCodexToolStatus(raw string, exitCode *int32) (string, bool) {
	lower := strings.ToLower(strings.TrimSpace(raw))
	if lower == "declined" || lower == "cancelled" || lower == "canceled" {
		return "declined", true
	}
	if lower == "failed" || lower == "error" {
		return "failed", true
	}
	if exitCode != nil && *exitCode != 0 {
		return "failed", true
	}
	if lower == "inprogress" || lower == "in_progress" || lower == "running" {
		return "running", false
	}
	return "completed", false
}

func parseCodexPatchKind(raw json.RawMessage) string {
	if len(raw) == 0 {
		return "edit"
	}
	var asStr string
	if err := json.Unmarshal(raw, &asStr); err == nil {
		return normalizeFileChangeVerb(asStr)
	}
	var asObj struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &asObj); err == nil {
		return normalizeFileChangeVerb(asObj.Type)
	}
	return "edit"
}

func normalizeFileChangeVerb(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "add", "create", "created":
		return "create"
	case "delete", "deleted", "remove":
		return "delete"
	default:
		return "edit"
	}
}

func countUnifiedDiffLines(diff string) (int32, int32) {
	var added, deleted int32
	for line := range strings.SplitSeq(diff, "\n") {
		if strings.HasPrefix(line, "+++") || strings.HasPrefix(line, "---") {
			continue
		}
		if strings.HasPrefix(line, "+") {
			added++
		}
		if strings.HasPrefix(line, "-") {
			deleted++
		}
	}
	return added, deleted
}

func extractFirstDiffFilePath(diff string) string {
	for line := range strings.SplitSeq(diff, "\n") {
		if after, ok := strings.CutPrefix(line, "+++ b/"); ok {
			return strings.TrimSpace(after)
		}
		if strings.HasPrefix(line, "diff --git ") {
			fields := strings.Fields(line)
			if len(fields) >= 4 {
				return strings.TrimPrefix(fields[3], "b/")
			}
		}
	}
	return ""
}

func (s *codexTurnState) recordItemStart(itemID, phase string) {
	if s.itemStartedAt == nil {
		s.itemStartedAt = make(map[string]time.Time)
	}
	s.itemStartedAt[itemID] = time.Now()
	if phase != "" {
		s.setItemPhase(itemID, phase)
	}
}

func (s *codexTurnState) setItemPhase(itemID, phase string) {
	if itemID == "" || strings.TrimSpace(phase) == "" {
		return
	}
	if s.itemPhases == nil {
		s.itemPhases = make(map[string]string)
	}
	s.itemPhases[itemID] = strings.TrimSpace(phase)
}

func (s *codexTurnState) itemPhase(itemID, fallback string) string {
	if s.itemPhases != nil {
		if p := s.itemPhases[itemID]; p != "" {
			return p
		}
	}
	return strings.TrimSpace(fallback)
}

func (s *codexTurnState) hasStreamedItem(itemID string) bool {
	if itemID == "" {
		return s.text.Len() > 0
	}
	return s.streamedItems != nil && s.streamedItems[itemID]
}

func (s *codexTurnState) appendTurnText(itemID, clean string) {
	if itemID != "" {
		if s.streamedItems == nil {
			s.streamedItems = make(map[string]bool)
		}
		s.streamedItems[itemID] = true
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
	if s.itemStartedAt == nil {
		return 0
	}
	started, ok := s.itemStartedAt[itemID]
	if !ok {
		return 0
	}
	return max(time.Since(started).Milliseconds(), 1)
}
