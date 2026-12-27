package hooks

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

const minQuotedBytes = 2

type yamlLine struct {
	lineNum int
	indent  int
	text    string
}

func parseHooksYAML(content string) ([]rawHookSpec, error) {
	lines, err := extractHooksYAMLLines(content)
	if err != nil || len(lines) == 0 {
		return nil, err
	}
	return parseHookYAMLItems(lines)
}

func extractHooksYAMLLines(content string) ([]yamlLine, error) {
	rawLines := strings.Split(content, "\n")
	inHooks := false
	var collected []yamlLine
	for i, raw := range rawLines {
		cleaned := stripYAMLComment(strings.TrimSuffix(raw, "\r"))
		trimmed := strings.TrimSpace(cleaned)
		if trimmed == "" || trimmed == "---" || trimmed == "..." {
			continue
		}
		indent := countLeadingSpaces(cleaned)
		if !inHooks {
			started, err := matchTopLevelHooksKey(i+1, indent, trimmed)
			if err != nil {
				return nil, err
			}
			inHooks = started
			continue
		}
		if indent == 0 && !strings.HasPrefix(trimmed, "-") {
			break
		}
		collected = append(collected, yamlLine{lineNum: i + 1, indent: indent, text: trimmed})
	}
	return collected, nil
}

func matchTopLevelHooksKey(lineNum, indent int, trimmed string) (bool, error) {
	if indent != 0 {
		return false, nil
	}
	key, val, ok := parseYAMLKeyValue(trimmed)
	if !ok || key != "hooks" {
		return false, nil
	}
	if val == "" {
		return true, nil
	}
	if val == "[]" {
		return false, nil
	}
	return false, fmt.Errorf("line %d: hooks must be a list", lineNum)
}

type yamlItemParser struct {
	items      []rawHookSpec
	itemIndent int
	inArgs     bool
	argsIndent int
}

func parseHookYAMLItems(lines []yamlLine) ([]rawHookSpec, error) {
	first := lines[0]
	if !isYAMLListItem(first.text) {
		return nil, fmt.Errorf("line %d: expected '-' list item under hooks", first.lineNum)
	}
	p := yamlItemParser{itemIndent: first.indent}
	for _, line := range lines {
		if err := p.consume(line); err != nil {
			return nil, err
		}
	}
	return p.items, nil
}

func (p *yamlItemParser) consume(line yamlLine) error {
	if line.indent == p.itemIndent && isYAMLListItem(line.text) {
		p.inArgs = false
		p.items = append(p.items, rawHookSpec{})
		rest := strings.TrimSpace(strings.TrimPrefix(line.text, "-"))
		if rest == "" {
			return nil
		}
		return p.applyField(line.lineNum, line.indent+2, rest)
	}
	if len(p.items) == 0 {
		return fmt.Errorf("line %d: unexpected content before hook item", line.lineNum)
	}
	if p.inArgs && line.indent >= p.argsIndent && isYAMLListItem(line.text) {
		val, err := parseYAMLScalar(strings.TrimSpace(strings.TrimPrefix(line.text, "-")))
		if err != nil {
			return fmt.Errorf("line %d: %w", line.lineNum, err)
		}
		cur := &p.items[len(p.items)-1]
		cur.Args = append(cur.Args, val)
		return nil
	}
	p.inArgs = false
	return p.applyField(line.lineNum, line.indent, line.text)
}

func (p *yamlItemParser) applyField(lineNum, indent int, text string) error {
	key, val, ok := parseYAMLKeyValue(text)
	if !ok {
		return fmt.Errorf("line %d: expected key: value mapping, got %q", lineNum, text)
	}
	cur := &p.items[len(p.items)-1]
	expectArgs, err := applyYAMLHookField(cur, key, val)
	if err != nil {
		return fmt.Errorf("line %d: %w", lineNum, err)
	}
	if expectArgs {
		p.inArgs = true
		p.argsIndent = indent
	}
	return nil
}

func applyYAMLHookField(item *rawHookSpec, key, val string) (bool, error) {
	switch key {
	case "id", "name", "event", "command", "matcher", "source_path", "sourcePath", "project_id", "projectId":
		return false, applyYAMLStringField(item, key, val)
	case "args":
		return applyYAMLArgsField(item, val)
	case "enabled":
		return false, applyYAMLEnabledField(item, val)
	case "timeout_ms", "timeoutMs":
		return false, applyYAMLTimeoutField(item, val)
	default:
		return false, nil
	}
}

func applyYAMLStringField(item *rawHookSpec, key, val string) error {
	parsed, err := parseYAMLScalar(val)
	if err != nil {
		return err
	}
	switch key {
	case "id":
		item.ID = parsed
	case "name":
		item.Name = parsed
	case "event":
		item.Event = parsed
	case "command":
		item.Command = parsed
	case "matcher":
		item.Matcher = parsed
	case "source_path", "sourcePath":
		item.SourcePath = parsed
	case "project_id", "projectId":
		item.ProjectID = parsed
	}
	return nil
}

func applyYAMLArgsField(item *rawHookSpec, val string) (bool, error) {
	if val == "" {
		return true, nil
	}
	list, err := parseYAMLFlowList(val)
	if err != nil {
		return false, err
	}
	item.Args = list
	return false, nil
}

func applyYAMLEnabledField(item *rawHookSpec, val string) error {
	parsed, err := parseYAMLScalar(val)
	if err != nil {
		return err
	}
	b, err := strconv.ParseBool(strings.ToLower(parsed))
	if err != nil {
		return fmt.Errorf("invalid enabled boolean %q", val)
	}
	item.Enabled = &b
	return nil
}

func applyYAMLTimeoutField(item *rawHookSpec, val string) error {
	parsed, err := parseYAMLScalar(val)
	if err != nil {
		return err
	}
	n, err := strconv.ParseInt(parsed, 10, 32)
	if err != nil {
		return fmt.Errorf("invalid timeout_ms integer %q", val)
	}
	item.TimeoutMs = int32(n)
	return nil
}

func parseYAMLFlowList(raw string) ([]string, error) {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, "[") || !strings.HasSuffix(trimmed, "]") {
		return nil, fmt.Errorf("expected flow list [...], got %q", raw)
	}
	inner := strings.TrimSpace(trimmed[1 : len(trimmed)-1])
	if inner == "" {
		return []string{}, nil
	}
	tokens, err := splitYAMLFlowItems(inner)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(tokens))
	for _, tok := range tokens {
		scalar, err := parseYAMLScalar(tok)
		if err != nil {
			return nil, err
		}
		out = append(out, scalar)
	}
	return out, nil
}

type flowQuoteState struct {
	inSingle bool
	inDouble bool
	escaped  bool
}

func (s *flowQuoteState) inQuotes() bool {
	return s.inSingle || s.inDouble
}

func (s *flowQuoteState) advance(ch byte) {
	if s.escaped {
		s.escaped = false
		return
	}
	if s.inDouble {
		if ch == '\\' {
			s.escaped = true
		}
		if ch == '"' {
			s.inDouble = false
		}
		return
	}
	if s.inSingle {
		if ch == '\'' {
			s.inSingle = false
		}
		return
	}
	if ch == '"' {
		s.inDouble = true
		return
	}
	if ch == '\'' {
		s.inSingle = true
	}
}

func splitYAMLFlowItems(inner string) ([]string, error) {
	var items []string
	var cur strings.Builder
	var st flowQuoteState
	for i := 0; i < len(inner); i++ {
		ch := inner[i]
		if !st.inQuotes() && ch == ',' {
			items = append(items, strings.TrimSpace(cur.String()))
			cur.Reset()
			continue
		}
		st.advance(ch)
		cur.WriteByte(ch)
	}
	if st.inQuotes() {
		return nil, errors.New("unterminated quote in flow list")
	}
	items = append(items, strings.TrimSpace(cur.String()))
	return items, nil
}

func parseYAMLScalar(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) < minQuotedBytes {
		return trimmed, nil
	}
	if trimmed[0] == '"' && trimmed[len(trimmed)-1] == '"' {
		return strconv.Unquote(trimmed)
	}
	if trimmed[0] == '\'' && trimmed[len(trimmed)-1] == '\'' {
		inner := trimmed[1 : len(trimmed)-1]
		return strings.ReplaceAll(inner, "''", "'"), nil
	}
	return trimmed, nil
}

func stripYAMLComment(line string) string {
	var st flowQuoteState
	for i := 0; i < len(line); i++ {
		ch := line[i]
		if !st.inQuotes() && ch == '#' && (i == 0 || line[i-1] == ' ' || line[i-1] == '\t') {
			return line[:i]
		}
		st.advance(ch)
	}
	return line
}

func isYAMLListItem(trimmed string) bool {
	return trimmed == "-" || strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "-\t")
}

func parseYAMLKeyValue(text string) (string, string, bool) {
	idx := strings.IndexByte(text, ':')
	if idx <= 0 {
		return "", "", false
	}
	key := strings.TrimSpace(text[:idx])
	val := strings.TrimSpace(text[idx+1:])
	if key == "" {
		return "", "", false
	}
	return key, val, true
}

func countLeadingSpaces(line string) int {
	n := 0
	for _, r := range line {
		if r == ' ' {
			n++
			continue
		}
		if r == '\t' {
			n += 2
			continue
		}
		break
	}
	return n
}
