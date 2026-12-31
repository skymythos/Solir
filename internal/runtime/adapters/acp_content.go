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
	unified, added, deleted := formatTextHunk(item.OldText, item.NewText)
	return acpDiffContent{Path: item.Path, Diff: strings.TrimSuffix(unified, "\n"), Added: added, Deleted: deleted}
}

func formatTextHunk(oldText, newText string) (string, int32, int32) {
	var b strings.Builder
	writeLines := func(prefix byte, text string) int32 {
		if text == "" {
			return 0
		}
		var count int32
		for line := range strings.SplitSeq(strings.TrimSuffix(text, "\n"), "\n") {
			b.WriteByte(prefix)
			b.WriteString(line)
			b.WriteByte('\n')
			count++
		}
		return count
	}
	deleted := writeLines('-', oldText)
	added := writeLines('+', newText)
	return b.String(), added, deleted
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

func (p *parsedTurnRequest) acpToolInput(raw json.RawMessage) (command, path string, verified bool) {
	var obj struct {
		Command          string `json:"command"`
		CommandLine      string `json:"CommandLine"`
		Cmd              string `json:"cmd"`
		Path             string `json:"path"`
		FilePath         string `json:"filePath"`
		File             string `json:"file_path"`
		Cwd              string `json:"cwd"`
		WorkingDirectory string `json:"working_directory"`
	}
	if json.Unmarshal(raw, &obj) != nil {
		return "", "", false
	}
	command = firstNonEmpty(obj.Command, obj.CommandLine, obj.Cmd)
	path = firstNonEmpty(obj.Path, obj.FilePath, obj.File)
	if p.toolID != "agy" || command == "" || path != "" {
		return command, path, false
	}
	for _, rawCommand := range []string{obj.Command, obj.CommandLine, obj.Cmd} {
		if rawCommand != "" && rawCommand != command {
			return command, path, false
		}
	}
	return command, path, p.verifiesCommand(command, obj.Cwd) && p.verifiesCommand(command, obj.WorkingDirectory)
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
	state.contextWindow = positiveOr(u.Size, state.contextWindow)
	applyACPUsage(u.Usage, state)
	var meta *acpTurnUsageMeta
	if u.Meta != nil && u.Meta.Antigravity != nil {
		meta = u.Meta.Antigravity.TurnUsage
	}
	if meta != nil {
		meta.apply(state)
	}
	if u.Size > 0 || u.Usage != nil || meta != nil || u.Used > 0 {
		state.emitUsage(parsed, u.Used)
	}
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
