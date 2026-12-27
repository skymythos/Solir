package localenv

import (
	"strconv"
	"strings"
)

const minQuotedBytes = 2

type tomlHookSectionKind int

const (
	tomlSectionNone tomlHookSectionKind = iota
	tomlSectionHookMap
	tomlSectionHookEntry
)

func parseCodexTOMLHooks(content, sourcePath string) []parsedHookSpec {
	var out []parsedHookSpec
	section := tomlSectionNone
	var current parsedHookSpec
	flush := func() {
		if strings.TrimSpace(current.command) != "" {
			out = append(out, current)
		}
		current = parsedHookSpec{}
	}
	for line := range strings.SplitSeq(content, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if nextKind, nextSpec, isHeader := parseTOMLHookHeader(trimmed, sourcePath); isHeader {
			flush()
			section = nextKind
			current = nextSpec
			continue
		}
		if section == tomlSectionNone {
			continue
		}
		k, v, ok := strings.Cut(trimmed, "=")
		if !ok {
			continue
		}
		applyTOMLHookKeyValue(section, strings.TrimSpace(k), strings.TrimSpace(v), sourcePath, &current, &out)
	}
	flush()
	return out
}

func parseTOMLHookHeader(trimmed, sourcePath string) (tomlHookSectionKind, parsedHookSpec, bool) {
	if strings.HasPrefix(trimmed, "[[") && strings.HasSuffix(trimmed, "]]") {
		inner := strings.TrimSpace(trimmed[2 : len(trimmed)-2])
		if inner == "hooks" {
			return tomlSectionHookEntry, parsedHookSpec{sourcePath: sourcePath}, true
		}
		if rest, ok := strings.CutPrefix(inner, "hooks."); ok {
			ev := unquoteTOMLString(rest)
			return tomlSectionHookEntry, parsedHookSpec{event: ev, sourcePath: sourcePath}, true
		}
		return tomlSectionNone, parsedHookSpec{}, true
	}
	if !strings.HasPrefix(trimmed, "[") || !strings.HasSuffix(trimmed, "]") {
		return tomlSectionNone, parsedHookSpec{}, false
	}
	inner := strings.TrimSpace(trimmed[1 : len(trimmed)-1])
	if inner == "hooks" {
		return tomlSectionHookMap, parsedHookSpec{}, true
	}
	if rest, ok := strings.CutPrefix(inner, "hooks."); ok {
		name := unquoteTOMLString(rest)
		return tomlSectionHookEntry, parsedHookSpec{name: name, event: name, sourcePath: sourcePath}, true
	}
	return tomlSectionNone, parsedHookSpec{}, true
}

func applyTOMLHookKeyValue(
	section tomlHookSectionKind,
	key, val, sourcePath string,
	current *parsedHookSpec,
	out *[]parsedHookSpec,
) {
	if section == tomlSectionHookMap {
		if spec, ok := parseTOMLMapHookLine(key, val, sourcePath); ok {
			*out = append(*out, spec)
		}
		return
	}
	switch key {
	case "name":
		current.name = unquoteTOMLString(val)
	case "event":
		current.event = unquoteTOMLString(val)
	case "matcher":
		current.matcher = unquoteTOMLString(val)
	case "command":
		current.command = unquoteTOMLString(val)
	case "args":
		current.args = parseTOMLStringArray(val)
	}
}

func parseTOMLMapHookLine(key, val, sourcePath string) (parsedHookSpec, bool) {
	cleaned := stripTOMLInlineComment(val)
	if strings.HasPrefix(cleaned, "[") {
		parts := parseTOMLStringArray(cleaned)
		if len(parts) == 0 {
			return parsedHookSpec{}, false
		}
		return parsedHookSpec{
			event:      key,
			command:    parts[0],
			args:       parts[1:],
			sourcePath: sourcePath,
		}, true
	}
	cmd := unquoteTOMLString(cleaned)
	if cmd == "" {
		return parsedHookSpec{}, false
	}
	return parsedHookSpec{
		event:      key,
		command:    cmd,
		sourcePath: sourcePath,
	}, true
}

func stripTOMLInlineComment(s string) string {
	end := tomlSeparator(s, '#')
	return strings.TrimSpace(s[:end])
}

func tomlSeparator(s string, separator byte) int {
	var inQuote byte
	escaped := false
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if escaped {
			escaped = false
			continue
		}
		if inQuote == '"' && ch == '\\' {
			escaped = true
			continue
		}
		if inQuote != 0 {
			if ch == inQuote {
				inQuote = 0
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			inQuote = ch
			continue
		}
		if ch == separator {
			return i
		}
	}
	return len(s)
}

func unquoteTOMLString(raw string) string {
	cleaned := stripTOMLInlineComment(raw)
	if len(cleaned) >= minQuotedBytes && cleaned[0] == '"' && cleaned[len(cleaned)-1] == '"' {
		if unquoted, err := strconv.Unquote(cleaned); err == nil {
			return strings.TrimSpace(unquoted)
		}
		return strings.TrimSpace(cleaned[1 : len(cleaned)-1])
	}
	if len(cleaned) >= minQuotedBytes && cleaned[0] == '\'' && cleaned[len(cleaned)-1] == '\'' {
		return strings.TrimSpace(cleaned[1 : len(cleaned)-1])
	}
	return strings.TrimSpace(cleaned)
}

func parseTOMLStringArray(raw string) []string {
	cleaned := stripTOMLInlineComment(raw)
	if !strings.HasPrefix(cleaned, "[") || !strings.HasSuffix(cleaned, "]") {
		return nil
	}
	inner := strings.TrimSpace(cleaned[1 : len(cleaned)-1])
	if inner == "" {
		return []string{}
	}
	parts := splitTOMLArrayItems(inner)
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if val := unquoteTOMLString(part); val != "" {
			out = append(out, val)
		}
	}
	return out
}

func splitTOMLArrayItems(inner string) []string {
	var items []string
	for {
		end := tomlSeparator(inner, ',')
		items = append(items, inner[:end])
		if end == len(inner) {
			return items
		}
		inner = inner[end+1:]
	}
}
