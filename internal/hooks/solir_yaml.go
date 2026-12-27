package hooks

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
)

const maxPortNumber = 65535

type ProjectScript struct {
	Name          string
	Command       string
	Phase         string
	ContentSHA256 string
}

type ProjectDefaults struct {
	CLI     string
	Model   string
	Profile string
}

type ProjectConfig struct {
	RequireQualityGate bool
	ConfigPath         string
	Found              bool
	SetupScripts       []ProjectScript
	ArchiveScripts     []ProjectScript
	NamedScripts       []ProjectScript
	DeclaredPorts      []int
	Defaults           ProjectDefaults
}

type yamlSectionBlock struct {
	key       string
	lineNum   int
	inlineVal string
	lines     []yamlLine
}

const LocalGateLabel = "\n+ local quality gate (native Go and Swift tests)"

func ComputeProjectScriptSHA256(phase, name, command string) string {
	canonical := strings.TrimSpace(phase) + "\n" + strings.TrimSpace(name) + "\n" + strings.TrimSpace(command)
	return auth.ComputeContentSHA256([]byte(canonical))
}

func LoadProjectConfig(projectDir string) (ProjectConfig, error) {
	dir := strings.TrimSpace(projectDir)
	if dir == "" {
		return ProjectConfig{}, nil
	}
	cfgPath := resolveProjectConfigYAMLPath(dir)
	if cfgPath == "" {
		return ProjectConfig{Found: false}, nil
	}
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		return ProjectConfig{}, fmt.Errorf("read project config %s: %w", cfgPath, err)
	}
	return ParseProjectConfigBytes(raw, cfgPath)
}

func ParseProjectConfigBytes(raw []byte, configPath string) (ProjectConfig, error) {
	cfg := ProjectConfig{
		ConfigPath:     configPath,
		Found:          true,
		SetupScripts:   []ProjectScript{},
		ArchiveScripts: []ProjectScript{},
		NamedScripts:   []ProjectScript{},
		DeclaredPorts:  []int{},
	}
	trimmed := bytes.TrimSpace(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}))
	if len(trimmed) == 0 {
		return cfg, nil
	}
	sections := splitTopLevelYAMLSections(string(trimmed))
	for _, sec := range sections {
		if err := applyProjectConfigSection(&cfg, sec); err != nil {
			return ProjectConfig{}, fmt.Errorf("parse %s: %w", configPath, err)
		}
	}
	if cfg.RequireQualityGate {
		for i, s := range cfg.NamedScripts {
			if s.Name == "verify" {
				cfg.NamedScripts[i].ContentSHA256 = ComputeProjectScriptSHA256("scripts", "verify", s.Command+LocalGateLabel)
			}
		}
	}
	return cfg, nil
}

func (c ProjectConfig) FindScript(phase, scriptName string) (ProjectScript, bool) {
	targetName := strings.TrimSpace(scriptName)
	if targetName == "" {
		return ProjectScript{}, false
	}
	normPhase := normalizeScriptPhase(phase)
	if normPhase != "" {
		return findScriptInSlice(c.scriptsForPhase(normPhase), targetName)
	}
	for _, list := range [][]ProjectScript{c.SetupScripts, c.ArchiveScripts, c.NamedScripts} {
		if found, ok := findScriptInSlice(list, targetName); ok {
			return found, true
		}
	}
	return ProjectScript{}, false
}

func (c ProjectConfig) scriptsForPhase(normPhase string) []ProjectScript {
	switch normPhase {
	case "setup":
		return c.SetupScripts
	case "archive":
		return c.ArchiveScripts
	case "scripts":
		return c.NamedScripts
	default:
		return nil
	}
}

func normalizeScriptPhase(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "setup":
		return "setup"
	case "archive":
		return "archive"
	case "scripts", "script", "named":
		return "scripts"
	default:
		return ""
	}
}

func findScriptInSlice(list []ProjectScript, name string) (ProjectScript, bool) {
	for _, s := range list {
		if s.Name == name {
			return s, true
		}
	}
	return ProjectScript{}, false
}

func resolveProjectConfigYAMLPath(projectDir string) string {
	for _, name := range []string{"solir.yaml", "solir.yml"} {
		candidate := filepath.Join(projectDir, name)
		info, err := os.Stat(candidate)
		if err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

func splitTopLevelYAMLSections(content string) []yamlSectionBlock {
	var sections []yamlSectionBlock
	var current *yamlSectionBlock
	for idx, raw := range strings.Split(content, "\n") {
		cleaned := stripYAMLComment(strings.TrimSuffix(raw, "\r"))
		trimmed := strings.TrimSpace(cleaned)
		if trimmed == "" || trimmed == "---" || trimmed == "..." {
			continue
		}
		indent := countLeadingSpaces(cleaned)
		if indent == 0 && !isYAMLListItem(trimmed) {
			key, val, ok := parseYAMLKeyValue(trimmed)
			if !ok {
				current = nil
				continue
			}
			sections = append(sections, yamlSectionBlock{
				key:       key,
				lineNum:   idx + 1,
				inlineVal: val,
			})
			current = &sections[len(sections)-1]
			continue
		}
		if current != nil {
			current.lines = append(current.lines, yamlLine{
				lineNum: idx + 1,
				indent:  indent,
				text:    trimmed,
			})
		}
	}
	return sections
}

func applyProjectConfigSection(cfg *ProjectConfig, sec yamlSectionBlock) error {
	switch sec.key {
	case "quality_gate":
		if sec.inlineVal != "required" || len(sec.lines) != 0 {
			return fmt.Errorf("quality_gate must be required")
		}
		cfg.RequireQualityGate = true
		return nil
	case "setup":
		var err error
		cfg.SetupScripts, err = parseProjectScriptsSection("setup", sec)
		return err
	case "archive":
		var err error
		cfg.ArchiveScripts, err = parseProjectScriptsSection("archive", sec)
		return err
	case "scripts":
		var err error
		cfg.NamedScripts, err = parseProjectScriptsSection("scripts", sec)
		return err
	case "ports":
		ports, err := parseProjectPortsSection(sec)
		if err != nil {
			return err
		}
		cfg.DeclaredPorts = ports
		return nil
	case "defaults":
		defaults, err := parseProjectDefaultsSection(sec)
		if err != nil {
			return err
		}
		cfg.Defaults = defaults
		return nil
	default:
		return nil
	}
}

func parseProjectScriptsSection(phase string, sec yamlSectionBlock) ([]ProjectScript, error) {
	if sec.inlineVal != "" {
		return parseInlineScriptsValue(phase, sec.lineNum, sec.inlineVal)
	}
	if len(sec.lines) == 0 {
		return []ProjectScript{}, nil
	}
	if isYAMLListItem(sec.lines[0].text) {
		return parseBlockListScripts(phase, sec.lines)
	}
	return parseBlockMapScripts(phase, sec.lines)
}

func parseInlineScriptsValue(phase string, lineNum int, inlineVal string) ([]ProjectScript, error) {
	trimmed := strings.TrimSpace(inlineVal)
	if trimmed == "[]" || trimmed == "{}" {
		return []ProjectScript{}, nil
	}
	if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
		items, err := parseYAMLFlowList(trimmed)
		if err != nil {
			return nil, fmt.Errorf("line %d: %w", lineNum, err)
		}
		out := make([]ProjectScript, 0, len(items))
		for idx, cmd := range items {
			cleanCmd := strings.TrimSpace(cmd)
			if cleanCmd == "" {
				continue
			}
			out = append(out, buildProjectScript(phase, fmt.Sprintf("%s-%d", phase, idx+1), cleanCmd))
		}
		return out, nil
	}
	scalar, err := parseYAMLScalar(trimmed)
	if err != nil {
		return nil, fmt.Errorf("line %d: %w", lineNum, err)
	}
	cleanCmd := strings.TrimSpace(scalar)
	if cleanCmd == "" {
		return []ProjectScript{}, nil
	}
	return []ProjectScript{buildProjectScript(phase, phase+"-1", cleanCmd)}, nil
}

type rawProjectScriptItem struct {
	name    string
	command string
	lineNum int
}

func parseBlockListScripts(phase string, lines []yamlLine) ([]ProjectScript, error) {
	itemIndent := lines[0].indent
	var items []rawProjectScriptItem
	for _, line := range lines {
		if line.indent == itemIndent && isYAMLListItem(line.text) {
			item, err := parseScriptListStartLine(line)
			if err != nil {
				return nil, err
			}
			items = append(items, item)
			continue
		}
		if len(items) == 0 {
			return nil, fmt.Errorf("line %d: unexpected line before %s list item", line.lineNum, phase)
		}
		if err := applyScriptObjectField(&items[len(items)-1], line.lineNum, line.text); err != nil {
			return nil, err
		}
	}
	return finalizeProjectScriptItems(phase, items)
}

func parseScriptListStartLine(line yamlLine) (rawProjectScriptItem, error) {
	rest := strings.TrimSpace(strings.TrimPrefix(line.text, "-"))
	item := rawProjectScriptItem{lineNum: line.lineNum}
	if rest == "" {
		return item, nil
	}
	if isKnownScriptObjectField(rest) {
		if err := applyScriptObjectField(&item, line.lineNum, rest); err != nil {
			return rawProjectScriptItem{}, err
		}
		return item, nil
	}
	cmd, err := parseYAMLScalar(rest)
	if err != nil {
		return rawProjectScriptItem{}, fmt.Errorf("line %d: %w", line.lineNum, err)
	}
	item.command = strings.TrimSpace(cmd)
	return item, nil
}

func isKnownScriptObjectField(text string) bool {
	key, _, ok := parseYAMLMappingPair(text)
	if !ok {
		return false
	}
	switch key {
	case "name", "id", "command", "cmd":
		return true
	default:
		return false
	}
}

func applyScriptObjectField(item *rawProjectScriptItem, lineNum int, text string) error {
	key, val, ok := parseYAMLMappingPair(text)
	if !ok {
		return fmt.Errorf("line %d: expected key: value mapping, got %q", lineNum, text)
	}
	parsed, err := parseYAMLScalar(val)
	if err != nil {
		return fmt.Errorf("line %d: %w", lineNum, err)
	}
	switch key {
	case "name", "id":
		item.name = strings.TrimSpace(parsed)
	case "command", "cmd":
		item.command = strings.TrimSpace(parsed)
	}
	return nil
}

func finalizeProjectScriptItems(phase string, items []rawProjectScriptItem) ([]ProjectScript, error) {
	out := make([]ProjectScript, 0, len(items))
	for idx, item := range items {
		if item.command == "" {
			return nil, fmt.Errorf("line %d: %s script command is required", item.lineNum, phase)
		}
		name := item.name
		if name == "" {
			name = fmt.Sprintf("%s-%d", phase, idx+1)
		}
		out = append(out, buildProjectScript(phase, name, item.command))
	}
	return out, nil
}

func parseBlockMapScripts(phase string, lines []yamlLine) ([]ProjectScript, error) {
	baseIndent := lines[0].indent
	out := make([]ProjectScript, 0, len(lines))
	for _, line := range lines {
		if line.indent != baseIndent {
			continue
		}
		rawKey, rawVal, ok := parseYAMLMappingPair(line.text)
		if !ok {
			return nil, fmt.Errorf("line %d: expected script mapping in %s, got %q", line.lineNum, phase, line.text)
		}
		name, err := parseYAMLScalar(rawKey)
		if err != nil {
			return nil, fmt.Errorf("line %d: %w", line.lineNum, err)
		}
		cmd, err := parseYAMLScalar(rawVal)
		if err != nil {
			return nil, fmt.Errorf("line %d: %w", line.lineNum, err)
		}
		cleanName := strings.TrimSpace(name)
		cleanCmd := strings.TrimSpace(cmd)
		if cleanName == "" || cleanCmd == "" {
			return nil, fmt.Errorf("line %d: %s script requires non-empty name and command", line.lineNum, phase)
		}
		out = append(out, buildProjectScript(phase, cleanName, cleanCmd))
	}
	return out, nil
}

func parseProjectPortsSection(sec yamlSectionBlock) ([]int, error) {
	var rawTokens []string
	if sec.inlineVal != "" {
		tokens, err := extractInlinePortTokens(sec.lineNum, sec.inlineVal)
		if err != nil {
			return nil, err
		}
		rawTokens = tokens
	}
	for _, line := range sec.lines {
		if !isYAMLListItem(line.text) {
			return nil, fmt.Errorf("line %d: expected '-' list item under ports", line.lineNum)
		}
		rest := strings.TrimSpace(strings.TrimPrefix(line.text, "-"))
		rawTokens = append(rawTokens, rest)
	}
	return normalizeDeclaredPorts(sec.lineNum, rawTokens)
}

func extractInlinePortTokens(lineNum int, inlineVal string) ([]string, error) {
	trimmed := strings.TrimSpace(inlineVal)
	if trimmed == "[]" {
		return nil, nil
	}
	if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
		items, err := parseYAMLFlowList(trimmed)
		if err != nil {
			return nil, fmt.Errorf("line %d: %w", lineNum, err)
		}
		return items, nil
	}
	return []string{trimmed}, nil
}

func normalizeDeclaredPorts(lineNum int, rawTokens []string) ([]int, error) {
	out := make([]int, 0, len(rawTokens))
	seen := make(map[int]struct{}, len(rawTokens))
	for _, tok := range rawTokens {
		scalar, err := parseYAMLScalar(tok)
		if err != nil {
			return nil, fmt.Errorf("line %d: %w", lineNum, err)
		}
		port, err := strconv.Atoi(strings.TrimSpace(scalar))
		if err != nil || port < 1 || port > maxPortNumber {
			return nil, fmt.Errorf("line %d: invalid port %q", lineNum, tok)
		}
		if _, dup := seen[port]; dup {
			continue
		}
		seen[port] = struct{}{}
		out = append(out, port)
	}
	return out, nil
}

func parseProjectDefaultsSection(sec yamlSectionBlock) (ProjectDefaults, error) {
	if sec.inlineVal != "" && strings.TrimSpace(sec.inlineVal) != "{}" {
		return ProjectDefaults{}, fmt.Errorf("line %d: defaults must be a mapping", sec.lineNum)
	}
	var out ProjectDefaults
	for _, line := range sec.lines {
		key, val, ok := parseYAMLMappingPair(line.text)
		if !ok {
			return ProjectDefaults{}, fmt.Errorf("line %d: expected defaults key: value, got %q", line.lineNum, line.text)
		}
		parsed, err := parseYAMLScalar(val)
		if err != nil {
			return ProjectDefaults{}, fmt.Errorf("line %d: %w", line.lineNum, err)
		}
		switch key {
		case "cli":
			out.CLI = strings.TrimSpace(parsed)
		case "model":
			out.Model = strings.TrimSpace(parsed)
		case "profile":
			out.Profile = strings.TrimSpace(parsed)
		}
	}
	return out, nil
}

func parseYAMLMappingPair(text string) (string, string, bool) {
	var st flowQuoteState
	for i := 0; i < len(text); i++ {
		ch := text[i]
		if st.inQuotes() || ch != ':' {
			st.advance(ch)
			continue
		}
		if i+1 < len(text) && text[i+1] != ' ' && text[i+1] != '\t' {
			continue
		}
		key := strings.TrimSpace(text[:i])
		if key == "" {
			return "", "", false
		}
		return key, strings.TrimSpace(text[i+1:]), true
	}
	return "", "", false
}

func buildProjectScript(phase, name, command string) ProjectScript {
	cleanPhase := strings.TrimSpace(phase)
	cleanName := strings.TrimSpace(name)
	cleanCmd := strings.TrimSpace(command)
	return ProjectScript{
		Name:          cleanName,
		Command:       cleanCmd,
		Phase:         cleanPhase,
		ContentSHA256: ComputeProjectScriptSHA256(cleanPhase, cleanName, cleanCmd),
	}
}
