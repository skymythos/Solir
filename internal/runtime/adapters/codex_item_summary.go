package adapters

import (
	"encoding/json"
	"path/filepath"
	"strings"
)

const diffHeaderFields = 4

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
			if len(fields) >= diffHeaderFields {
				return strings.TrimPrefix(fields[3], "b/")
			}
		}
	}
	return ""
}
