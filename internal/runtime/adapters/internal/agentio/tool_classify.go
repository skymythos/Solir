package agentio

import (
	"cmp"
	"encoding/json"
	"path/filepath"
	"strings"
)

func ParseToolParams(rawInput json.RawMessage) map[string]any {
	var params map[string]any
	if err := json.Unmarshal(rawInput, &params); err != nil {
		return nil
	}
	return params
}

func ClassifyClaudeToolUse(name string, params map[string]any, scrub func(string) string) (string, string, string, string) {
	cmd := scrub(ToolParamString(params, "command", "query", "pattern", "url"))
	filePath := scrub(ToolParamString(params, "file_path", "path"))
	lower := strings.ToLower(strings.TrimSpace(name))
	switch lower {
	case "read", "notebookread":
		return "read", cmd, filePath, cmp.Or(filepath.Base(filePath), name)
	case "glob", "ls":
		return "list", cmd, filePath, cmp.Or(filePath, cmd, name)
	case "grep", "search":
		return "search", cmd, filePath, cmp.Or(cmd, filePath, name)
	case "bash":
		return "command", cmd, filePath, cmp.Or(cmd, name)
	case "edit", "write", "multiedit", "notebookedit":
		return "file_change", cmd, filePath, cmp.Or(filepath.Base(filePath), name)
	case "websearch", "webfetch":
		return "web_search", cmd, filePath, cmp.Or(cmd, name)
	}
	if strings.HasPrefix(lower, "mcp__") {
		return "mcp", cmd, filePath, name
	}
	return "tool", cmd, filePath, name
}

func ToolParamString(params map[string]any, keys ...string) string {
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
