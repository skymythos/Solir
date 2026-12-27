package adapters

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
)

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

func parseACPPlanStepID(entryID string, idx int) string {
	return firstNonEmpty(entryID, strconv.Itoa(idx+1))
}
