package adapters

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/isolation"
)

type acpInitParams struct {
	ProtocolVersion    int               `json:"protocolVersion"`
	ClientCapabilities acpClientCaps     `json:"clientCapabilities"`
	ClientInfo         acpClientInfoSpec `json:"clientInfo"`
}

type acpElicitationCapabilities struct {
	Form struct{} `json:"form"`
}

type acpClientCaps struct {
	Elicitation acpElicitationCapabilities `json:"elicitation"`
	FS          acpFSCaps                  `json:"fs"`
	Terminal    bool                       `json:"terminal"`
}

type acpFSCaps struct {
	ReadTextFile  bool `json:"readTextFile"`
	WriteTextFile bool `json:"writeTextFile"`
}

type acpClientInfoSpec struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type acpServerCaps struct {
	restoreMethod                   string
	supportsAntigravitySystemPrompt bool
	supportsCloseSession            bool
	supportsImagePrompt             bool
}

type acpInitResult struct {
	ProtocolVersion   int `json:"protocolVersion"`
	AgentCapabilities struct {
		LoadSession        bool `json:"loadSession"`
		PromptCapabilities struct {
			Image bool `json:"image"`
		} `json:"promptCapabilities"`
		SessionCapabilities struct {
			Resume *struct{} `json:"resume"`
			Close  *struct{} `json:"close"`
		} `json:"sessionCapabilities"`
		Meta struct {
			Antigravity struct {
				SystemPrompt struct {
					Append bool `json:"append"`
				} `json:"systemPrompt"`
			} `json:"antigravity"`
		} `json:"_meta"`
	} `json:"agentCapabilities"`
}

type acpMCPEnvVar struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type acpMCPServerEntry struct {
	Name    string         `json:"name"`
	Command string         `json:"command"`
	Args    []string       `json:"args"`
	Env     []acpMCPEnvVar `json:"env"`
}

type acpSessionNewParams struct {
	SessionID  string              `json:"sessionId,omitempty"`
	Cwd        string              `json:"cwd,omitempty"`
	MCPServers []acpMCPServerEntry `json:"mcpServers"`
	Model      string              `json:"model,omitempty"`
	Meta       map[string]any      `json:"_meta,omitempty"`
}

type acpConfigOptionValue struct {
	wireValue string
	Options   []acpConfigOptionValue `json:"options"`
	Value     string                 `json:"value"`
	Name      string                 `json:"name"`
}

type acpConfigOption struct {
	Category     string                 `json:"category"`
	ID           string                 `json:"id"`
	CurrentValue string                 `json:"currentValue"`
	Options      []acpConfigOptionValue `json:"options"`
}

func (o *acpConfigOption) UnmarshalJSON(raw []byte) error {
	var head struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		return err
	}
	if head.Type != "" && head.Type != "select" {
		return nil
	}
	type option acpConfigOption
	return json.Unmarshal(raw, (*option)(o))
}

type acpModeItem struct {
	ID string `json:"id"`
}

type acpSessionNewResult struct {
	SessionID string `json:"sessionId"`
	Models    *struct {
		AvailableModels []struct {
			ModelID string `json:"modelId"`
		} `json:"availableModels"`
		CurrentModelID string `json:"currentModelId"`
	} `json:"models"`
	Modes *struct {
		CurrentModeID  string        `json:"currentModeId"`
		AvailableModes []acpModeItem `json:"availableModes"`
	} `json:"modes"`
	ConfigOptions []acpConfigOption `json:"configOptions"`
}

type acpSessionMeta struct {
	toolID            string
	dshProvider       string
	generation        int64
	legacyModels      []acpConfigOptionValue
	legacyModes       []string
	legacyMode        string
	legacyModel       string
	hasModels         bool
	account           string
	prompted          bool
	acpSessionID      string
	availableModes    []string
	configOptionsByID map[string]acpConfigOption
	currentModel      string
	currentEffort     string
	currentMode       string
}

type acpPromptPart struct {
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
}

type acpSessionPromptParams struct {
	SessionID string          `json:"sessionId"`
	Prompt    []acpPromptPart `json:"prompt"`
}

type acpSessionCancelParams struct {
	SessionID string `json:"sessionId"`
}

type acpSessionHeader struct {
	SessionID string `json:"sessionId"`
}

type acpSessionUpdateParams struct {
	SessionID string            `json:"sessionId"`
	Update    *acpSessionUpdate `json:"update"`
}

type acpTurnUsageMeta struct {
	InputTokens       int64   `json:"inputTokens"`
	OutputTokens      int64   `json:"outputTokens"`
	CacheReadTokens   int64   `json:"cacheReadTokens"`
	CachedReadTokens  int64   `json:"cachedReadTokens"`
	CacheWriteTokens  int64   `json:"cacheWriteTokens"`
	CachedWriteTokens int64   `json:"cachedWriteTokens"`
	ThoughtTokens     int64   `json:"thoughtTokens"`
	TotalTokens       int64   `json:"totalTokens"`
	CostUSD           float64 `json:"costUsd"`
}

type acpSessionUpdate struct {
	SessionUpdate string            `json:"sessionUpdate"`
	Text          string            `json:"text"`
	Content       json.RawMessage   `json:"content"`
	ToolCallID    string            `json:"toolCallId"`
	Name          string            `json:"name"`
	Title         string            `json:"title"`
	Kind          string            `json:"kind"`
	Status        string            `json:"status"`
	Diff          string            `json:"diff"`
	Locations     []acpPermLocation `json:"locations"`
	RawInput      json.RawMessage   `json:"rawInput"`
	RawOutput     json.RawMessage   `json:"rawOutput"`
	Entries       []acpPlanEntry    `json:"entries"`
	Usage         *acpUsageBody     `json:"usage"`
	Used          int64             `json:"used"`
	Size          int64             `json:"size"`
	Meta          *struct {
		Antigravity *struct {
			TurnUsage *acpTurnUsageMeta `json:"turnUsage"`
		} `json:"antigravity"`
	} `json:"_meta"`
}

type acpContentItem struct {
	Type    string `json:"type"`
	Text    string `json:"text"`
	Diff    string `json:"diff"`
	Path    string `json:"path"`
	OldText string `json:"oldText"`
	NewText string `json:"newText"`
	Content *struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
}

type acpDiffContent struct {
	Path    string
	Diff    string
	Added   int32
	Deleted int32
}

type acpPlanEntry struct {
	ID       string `json:"id"`
	Content  string `json:"content"`
	Priority string `json:"priority"`
	Status   string `json:"status"`
}

type acpUsageBody struct {
	InputTokens       int64   `json:"inputTokens"`
	OutputTokens      int64   `json:"outputTokens"`
	CacheReadTokens   int64   `json:"cacheReadTokens"`
	CachedReadTokens  int64   `json:"cachedReadTokens"`
	CacheWriteTokens  int64   `json:"cacheWriteTokens"`
	CachedWriteTokens int64   `json:"cachedWriteTokens"`
	ContextWindow     int64   `json:"contextWindow"`
	CostUSD           float64 `json:"costUsd"`
}

type acpPermLocation struct {
	Path string
}

func (l *acpPermLocation) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return err
		}
		l.Path = strings.TrimSpace(s)
		return nil
	}
	var obj struct {
		Path string `json:"path"`
		URI  string `json:"uri"`
	}
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return err
	}
	l.Path = firstNonEmpty(obj.Path, obj.URI)
	return nil
}

type acpPermissionParams struct {
	SessionID string           `json:"sessionId"`
	RequestID string           `json:"requestId"`
	ToolCall  *acpPermToolCall `json:"toolCall"`
	Options   []acpPermOption  `json:"options"`
	Scope     string           `json:"impactScope"`
}

type acpPermToolCall struct {
	Content    json.RawMessage   `json:"content"`
	Name       string            `json:"name"`
	Args       json.RawMessage   `json:"args"`
	ToolCallID string            `json:"toolCallId"`
	Title      string            `json:"title"`
	Kind       string            `json:"kind"`
	Locations  []acpPermLocation `json:"locations"`
	RawInput   json.RawMessage   `json:"rawInput"`
}

type acpPermOption struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
}

type acpElicitationParams struct {
	SessionID       string          `json:"sessionId"`
	ElicitationID   string          `json:"elicitationId"`
	Message         string          `json:"message"`
	Mode            string          `json:"mode"`
	RequestedSchema json.RawMessage `json:"requestedSchema"`
}

type acpPromptResult struct {
	StopReason string        `json:"stopReason"`
	Text       string        `json:"text"`
	Model      string        `json:"model"`
	Usage      *acpUsageBody `json:"usage"`
}

func (res acpInitResult) capabilities() acpServerCaps {
	method := ""
	if res.AgentCapabilities.SessionCapabilities.Resume != nil {
		method = "session/resume"
	} else if res.AgentCapabilities.LoadSession {
		method = "session/load"
	}
	return acpServerCaps{
		restoreMethod:                   method,
		supportsAntigravitySystemPrompt: res.AgentCapabilities.Meta.Antigravity.SystemPrompt.Append,
		supportsCloseSession:            res.AgentCapabilities.SessionCapabilities.Close != nil,
		supportsImagePrompt:             res.AgentCapabilities.PromptCapabilities.Image,
	}
}

func buildACPMCPServers(specs []isolation.MCPServerSpec, envOverlay map[string]string) []acpMCPServerEntry {
	out := make([]acpMCPServerEntry, 0, len(specs))
	for _, srv := range specs {
		if strings.TrimSpace(srv.Name) == "" || strings.TrimSpace(srv.Command) == "" {
			continue
		}
		args := make([]string, len(srv.Args))
		copy(args, srv.Args)
		envList := collectACPMCPEnv(srv, envOverlay)
		out = append(out, acpMCPServerEntry{
			Name:    srv.Name,
			Command: srv.Command,
			Args:    args,
			Env:     envList,
		})
	}
	return out
}

func collectACPMCPEnv(srv isolation.MCPServerSpec, envOverlay map[string]string) []acpMCPEnvVar {
	merged := make(map[string]string, len(srv.Env)+len(srv.EnvVars))
	for _, key := range srv.EnvVars {
		if val, ok := envOverlay[key]; ok && val != "" {
			merged[key] = val
		}
	}
	maps.Copy(merged, srv.Env)
	if len(merged) == 0 {
		return []acpMCPEnvVar{}
	}
	keys := make([]string, 0, len(merged))
	for k := range merged {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	out := make([]acpMCPEnvVar, 0, len(keys))
	for _, k := range keys {
		out = append(out, acpMCPEnvVar{Name: k, Value: merged[k]})
	}
	return out
}

func qwenExitPlan(options []acpPermOption) bool {
	var approve, keep bool
	for _, opt := range options {
		approve = approve || (opt.OptionID == "default" && opt.Kind == "allow_once")
		keep = keep || (opt.OptionID == "plan" && opt.Kind == "reject_once")
	}
	return approve && keep
}

func acpPermissionOutcome(tool, decision string, options []acpPermOption) map[string]string {
	id := acpPermissionChoice(tool, decision, options)
	if id == "" {
		return map[string]string{"outcome": "cancelled"}
	}
	return map[string]string{"outcome": "selected", "optionId": id}
}

func acpPermissionChoice(tool, decision string, options []acpPermOption) string {
	accept := decision == "accept" || decision == "acceptForSession"
	if tool == "qwen" && qwenExitPlan(options) {
		if accept {
			return "default"
		}
		return "plan"
	}
	if tool == "qwen" && decision == "acceptForSession" && slices.ContainsFunc(options, qwenSessionGrant) {
		return "proceed_always"
	}
	kind := "reject_once"
	if accept {
		kind = "allow_once"
	}
	for _, opt := range options {
		if opt.Kind == kind {
			return opt.OptionID
		}
	}
	return ""
}

func qwenSessionGrant(opt acpPermOption) bool {
	return opt.Kind == "allow_always" && opt.OptionID == "proceed_always"
}

func parseACPUpdateContent(raw json.RawMessage) (string, []acpDiffContent) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return "", nil
	}
	if trimmed[0] == '{' {
		var item acpContentItem
		if err := json.Unmarshal(trimmed, &item); err != nil {
			return "", nil
		}
		return collectACPContentItems([]acpContentItem{item})
	}
	if trimmed[0] == '[' {
		var items []acpContentItem
		if err := json.Unmarshal(trimmed, &items); err != nil {
			return "", nil
		}
		return collectACPContentItems(items)
	}
	return "", nil
}

func collectACPContentItems(items []acpContentItem) (string, []acpDiffContent) {
	var textParts []string
	var diffs []acpDiffContent
	for _, item := range items {
		if item.Type == "diff" || item.Diff != "" || item.OldText != "" || item.NewText != "" {
			diffs = append(diffs, buildACPDiffContent(item))
			continue
		}
		if item.Text != "" {
			textParts = append(textParts, item.Text)
		}
		if item.Content != nil && item.Content.Text != "" {
			textParts = append(textParts, item.Content.Text)
		}
	}
	return strings.Join(textParts, ""), diffs
}

func buildACPDiffContent(item acpContentItem) acpDiffContent {
	if item.Diff != "" {
		added, deleted := countUnifiedDiffLines(item.Diff)
		return acpDiffContent{Path: item.Path, Diff: item.Diff, Added: added, Deleted: deleted}
	}
	unified, added, deleted := formatSimpleTextDiff(item.OldText, item.NewText)
	return acpDiffContent{Path: item.Path, Diff: unified, Added: added, Deleted: deleted}
}

func formatSimpleTextDiff(oldText, newText string) (string, int32, int32) {
	var b strings.Builder
	var added, deleted int32
	if oldText != "" {
		for line := range strings.SplitSeq(strings.TrimSuffix(oldText, "\n"), "\n") {
			b.WriteString("-")
			b.WriteString(line)
			b.WriteByte('\n')
			deleted++
		}
	}
	if newText != "" {
		for line := range strings.SplitSeq(strings.TrimSuffix(newText, "\n"), "\n") {
			b.WriteString("+")
			b.WriteString(line)
			b.WriteByte('\n')
			added++
		}
	}
	return strings.TrimSuffix(b.String(), "\n"), added, deleted
}

func extractACPLocationPaths(locs []acpPermLocation) []string {
	if len(locs) == 0 {
		return nil
	}
	out := make([]string, 0, len(locs))
	for _, loc := range locs {
		if loc.Path != "" {
			out = append(out, loc.Path)
		}
	}
	return out
}

func acpToolInput(raw json.RawMessage) (command, path string) {
	var obj struct {
		Command     string `json:"command"`
		CommandLine string `json:"CommandLine"`
		Cmd         string `json:"cmd"`
		Path        string `json:"path"`
		FilePath    string `json:"filePath"`
		File        string `json:"file_path"`
	}
	if json.Unmarshal(raw, &obj) != nil {
		return "", ""
	}
	return firstNonEmpty(obj.Command, obj.CommandLine, obj.Cmd), firstNonEmpty(obj.Path, obj.FilePath, obj.File)
}

func extractACPRawOutput(raw json.RawMessage) (string, int32, bool) {
	if len(raw) == 0 {
		return "", 0, false
	}
	var obj struct {
		Output   string `json:"output"`
		Stdout   string `json:"stdout"`
		Stderr   string `json:"stderr"`
		ExitCode *int32 `json:"exit_code"`
	}
	if json.Unmarshal(raw, &obj) != nil {
		return "", 0, false
	}
	text := firstNonEmpty(obj.Output, obj.Stdout, obj.Stderr)
	if obj.ExitCode != nil {
		return text, *obj.ExitCode, true
	}
	return text, 0, false
}

func mapACPEffortValue(effort string, opt acpConfigOption) string {
	clean := strings.ToLower(strings.TrimSpace(effort))
	if clean == "" {
		return ""
	}

	for _, item := range opt.Options {
		if strings.EqualFold(item.Value, clean) {
			return item.Value
		}
	}
	if clean == "max" {
		return mapACPEffortValue("xhigh", opt)
	}
	if clean == "xhigh" {
		for _, item := range opt.Options {
			if strings.EqualFold(item.Value, "high") {
				return item.Value
			}
		}
	}
	return ""
}

func resolveACPTargetMode(parsed *parsedTurnRequest, current string, available []string) string {
	if len(available) == 0 {
		return ""
	}
	want := "default"
	switch {
	case strings.EqualFold(parsed.collaborationMode, "plan"):
		want = "plan"
	case strings.EqualFold(parsed.permissionMode, "auto"):
		want = "auto"
	case strings.EqualFold(parsed.permissionMode, "strict"):
		want = "default"
	}
	targets := []string{want}
	if want != "plan" && strings.EqualFold(current, "plan") {
		targets = append(targets, "default", "ask", "build", "code")
	}
	for _, target := range targets {
		for _, mode := range available {
			if strings.EqualFold(mode, target) {
				return mode
			}
		}
	}
	return ""
}

func applyACPUsageUpdate(u *acpSessionUpdate, parsed *parsedTurnRequest, state *acpTurnState) {
	changed := false
	if u.Size > 0 {
		state.contextWindow = u.Size
		changed = true
	}
	if u.Usage != nil {
		applyACPUsage(u.Usage, state)
		changed = true
	}
	if u.Meta != nil && u.Meta.Antigravity != nil && u.Meta.Antigravity.TurnUsage != nil {
		tu := u.Meta.Antigravity.TurnUsage
		applyACPUsage(&acpUsageBody{
			InputTokens:       tu.InputTokens,
			OutputTokens:      tu.OutputTokens,
			CacheReadTokens:   tu.CacheReadTokens,
			CachedReadTokens:  tu.CachedReadTokens,
			CacheWriteTokens:  tu.CacheWriteTokens,
			CachedWriteTokens: tu.CachedWriteTokens,
			CostUSD:           tu.CostUSD,
		}, state)
		changed = true
	}
	if !changed && u.Used <= 0 {
		return
	}
	ev := parsed.baseEvent(EventUsageUpdated)
	ev.Model = state.model
	ev.InputTokens = state.inputTokens
	if ev.InputTokens == 0 && u.Used > 0 {
		ev.InputTokens = u.Used
	}
	ev.OutputTokens = state.outputTokens
	ev.CacheReadTokens = state.cacheReadTokens
	ev.CacheWriteTokens = state.cacheWriteTokens
	ev.ContextWindow = state.contextWindow
	ev.CostUSD = state.costUSD
	parsed.sink(ev)
}

func formatACPUserPromptWithSystem(parsed *parsedTurnRequest, isNewSession bool, serverSupportsSystemPrompt bool) string {
	if !isNewSession || parsed.systemPrompt == "" || serverSupportsSystemPrompt {
		return parsed.prompt
	}
	return fmt.Sprintf("[System Instructions]\n%s\n\n[User Request]\n%s", parsed.systemPrompt, parsed.prompt)
}

func normalizeACPToolStatus(status string) (string, bool, bool) {
	lower := strings.ToLower(strings.TrimSpace(status))
	switch lower {
	case "completed", "done", "succeeded", "success":
		return "completed", true, false
	case "failed", "error", "errored", "cancelled", "canceled":
		return "failed", true, true
	case "in_progress", "running":
		return "running", false, false
	default:
		return firstNonEmpty(lower, "pending"), false, false
	}
}

func mapACPToolKind(kind, name string) string {
	lower := strings.ToLower(strings.TrimSpace(kind))
	switch lower {
	case "execute", "command", "bash", "shell":
		return "command"
	case "edit", "write", "patch":
		return "edit"
	case "read", "search", "glob", "grep":
		return "read"
	}
	if strings.Contains(strings.ToLower(name), "command") {
		return "command"
	}
	return firstNonEmpty(lower, "tool")
}

func mapACPAgyAddDirs(workDir string, attachments []string) []string {
	if len(attachments) == 0 {
		return nil
	}
	cleanWork := strings.TrimSpace(workDir)
	seen := make(map[string]bool)
	var args []string
	for _, raw := range attachments {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		dir := p
		if idx := strings.LastIndex(p, "/"); idx > 0 {
			dir = p[:idx]
		}
		if dir == "" || dir == cleanWork || seen[dir] {
			continue
		}
		seen[dir] = true
		args = append(args, "--add-dir", dir)
	}
	return args
}

func isAutoOrEmptyModel(model string) bool {
	clean := strings.TrimSpace(model)
	return clean == "" || strings.EqualFold(clean, "auto") || strings.EqualFold(clean, "default")
}

func parseACPNewSessionMeta(res acpSessionNewResult, p *parsedTurnRequest) *acpSessionMeta {
	meta := &acpSessionMeta{
		acpSessionID: strings.TrimSpace(res.SessionID),
		toolID:       p.toolID,
	}
	if p.toolID == "dsh" && p.env["SOLIR_MAAS_API_KEY"] != "" {
		meta.dshProvider = "deepseek-official"
	}
	if res.Models != nil {
		meta.hasModels = true
		for _, model := range res.Models.AvailableModels {
			meta.legacyModels = append(meta.legacyModels, acpConfigOptionValue{Value: model.ModelID})
		}
		meta.legacyModel = strings.TrimSpace(res.Models.CurrentModelID)
	}
	if res.Modes != nil {
		meta.legacyMode = strings.TrimSpace(res.Modes.CurrentModeID)
		for _, m := range res.Modes.AvailableModes {
			if id := strings.TrimSpace(m.ID); id != "" {
				meta.legacyModes = append(meta.legacyModes, id)
			}
		}
	}
	meta.replaceOptions(res.ConfigOptions)
	return meta
}

func parseACPPlanStepID(entryID string, idx int) string {
	return firstNonEmpty(entryID, strconv.Itoa(idx+1))
}
