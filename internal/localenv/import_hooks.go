package localenv

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type parsedHookSpec struct {
	name       string
	event      string
	command    string
	args       []string
	matcher    string
	sourcePath string
}

type rawHookObject struct {
	Name    string          `json:"name"`
	Event   string          `json:"event"`
	Type    string          `json:"type"`
	Matcher string          `json:"matcher"`
	Command string          `json:"command"`
	Args    []string        `json:"args"`
	Hooks   []rawHookObject `json:"hooks"`
}

func scanClaudeHookCandidates(userHome string) []scannedImportCandidate {
	settingsPath := filepath.Join(userHome, ".claude", "settings.json")
	raw, ok := readBoundedFile(settingsPath)
	if !ok {
		return nil
	}
	var doc struct {
		Hooks json.RawMessage `json:"hooks"`
	}
	if json.Unmarshal(raw, &doc) != nil || len(doc.Hooks) == 0 {
		return nil
	}
	specs := parseHooksJSONPayload(doc.Hooks, settingsPath)
	return buildHookImportCandidates(configSourceClaude, specs)
}

func scanCodexHookCandidates(userHome string) []scannedImportCandidate {
	var specs []parsedHookSpec
	tomlPath := filepath.Join(userHome, ".codex", "config.toml")
	if raw, ok := readBoundedFile(tomlPath); ok {
		specs = append(specs, parseCodexTOMLHooks(string(raw), tomlPath)...)
	}
	jsonPath := filepath.Join(userHome, ".codex", "hooks.json")
	if raw, ok := readBoundedFile(jsonPath); ok {
		specs = append(specs, parseCodexHooksJSONFile(raw, jsonPath)...)
	}
	return buildHookImportCandidates(configSourceCodex, specs)
}

func parseCodexHooksJSONFile(raw []byte, sourcePath string) []parsedHookSpec {
	var wrapper struct {
		Hooks json.RawMessage `json:"hooks"`
	}
	if json.Unmarshal(raw, &wrapper) == nil && len(wrapper.Hooks) > 0 {
		return parseHooksJSONPayload(wrapper.Hooks, sourcePath)
	}
	return parseHooksJSONPayload(raw, sourcePath)
}

func parseHooksJSONPayload(raw json.RawMessage, sourcePath string) []parsedHookSpec {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil
	}
	if strings.HasPrefix(trimmed, "[") {
		return parseHookEntryList("", raw, sourcePath)
	}
	if !strings.HasPrefix(trimmed, "{") {
		return nil
	}
	var byEvent map[string]json.RawMessage
	if json.Unmarshal(raw, &byEvent) != nil {
		return nil
	}
	events := make([]string, 0, len(byEvent))
	for ev := range byEvent {
		events = append(events, ev)
	}
	slices.Sort(events)
	var out []parsedHookSpec
	for _, ev := range events {
		out = append(out, parseHookEventValue(ev, byEvent[ev], sourcePath)...)
	}
	return out
}

func parseHookEventValue(event string, raw json.RawMessage, sourcePath string) []parsedHookSpec {
	trimmed := strings.TrimSpace(string(raw))
	switch {
	case trimmed == "" || trimmed == "null":
		return nil
	case strings.HasPrefix(trimmed, `"`):
		return parseHookCommandString(event, raw, sourcePath)
	case strings.HasPrefix(trimmed, "["):
		return parseHookEntryList(event, raw, sourcePath)
	case strings.HasPrefix(trimmed, "{"):
		return parseHookEntryObject(event, raw, sourcePath)
	default:
		return nil
	}
}

func parseHookCommandString(event string, raw json.RawMessage, sourcePath string) []parsedHookSpec {
	var cmd string
	if json.Unmarshal(raw, &cmd) != nil || strings.TrimSpace(cmd) == "" {
		return nil
	}
	return []parsedHookSpec{{
		event:      strings.TrimSpace(event),
		command:    strings.TrimSpace(cmd),
		sourcePath: sourcePath,
	}}
}

func parseHookEntryList(defaultEvent string, raw json.RawMessage, sourcePath string) []parsedHookSpec {
	var items []json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return nil
	}
	var out []parsedHookSpec
	for _, item := range items {
		trimmed := strings.TrimSpace(string(item))
		if strings.HasPrefix(trimmed, `"`) {
			out = append(out, parseHookCommandString(defaultEvent, item, sourcePath)...)
			continue
		}
		if strings.HasPrefix(trimmed, "{") {
			out = append(out, parseHookEntryObject(defaultEvent, item, sourcePath)...)
		}
	}
	return out
}

func parseHookEntryObject(defaultEvent string, raw json.RawMessage, sourcePath string) []parsedHookSpec {
	var obj rawHookObject
	if json.Unmarshal(raw, &obj) != nil {
		return nil
	}
	event := firstNonEmpty(obj.Event, defaultEvent)
	if len(obj.Hooks) > 0 {
		return expandNestedHookObjects(obj.Hooks, event, obj.Matcher, sourcePath)
	}
	if strings.TrimSpace(obj.Command) == "" {
		return nil
	}
	return []parsedHookSpec{{
		name:       strings.TrimSpace(obj.Name),
		event:      event,
		command:    strings.TrimSpace(obj.Command),
		args:       cleanStringSlice(obj.Args),
		matcher:    strings.TrimSpace(obj.Matcher),
		sourcePath: sourcePath,
	}}
}

func expandNestedHookObjects(
	nested []rawHookObject,
	parentEvent, parentMatcher, sourcePath string,
) []parsedHookSpec {
	out := make([]parsedHookSpec, 0, len(nested))
	for _, sub := range nested {
		if strings.TrimSpace(sub.Command) == "" {
			continue
		}
		out = append(out, parsedHookSpec{
			name:       strings.TrimSpace(sub.Name),
			event:      firstNonEmpty(sub.Event, parentEvent),
			command:    strings.TrimSpace(sub.Command),
			args:       cleanStringSlice(sub.Args),
			matcher:    firstNonEmpty(sub.Matcher, parentMatcher),
			sourcePath: sourcePath,
		})
	}
	return out
}

func buildHookImportCandidates(source string, specs []parsedHookSpec) []scannedImportCandidate {
	usedIDs := make(map[string]int, len(specs))
	out := make([]scannedImportCandidate, 0, len(specs))
	for _, spec := range specs {
		event := firstNonEmpty(spec.event, "preToolUse")
		baseName := deriveHookName(spec, event)
		name, candID := uniqueHookNameAndID(source, baseName, usedIDs)
		args := spec.args
		if args == nil {
			args = []string{}
		}
		rec := importedHookRecord{
			ID:         candID,
			Name:       name,
			Event:      event,
			Command:    spec.command,
			Args:       args,
			Matcher:    spec.matcher,
			SourcePath: spec.sourcePath,
			Enabled:    true,
		}
		payload, err := json.Marshal(rec)
		if err != nil {
			continue
		}
		cand := &clefpb.ConfigImportCandidate{
			Id:                    candID,
			Source:                source,
			Category:              importCategoryHook,
			Name:                  name,
			SourcePath:            spec.sourcePath,
			Preview:               formatHookPreview(event, spec.command, args),
			ContentSha256:         auth.ComputeContentSHA256(payload),
			RequiresTrustApproval: true,
		}
		recCopy := rec
		out = append(out, scannedImportCandidate{
			proto:      cand,
			rawContent: payload,
			hook:       &recCopy,
		})
	}
	return out
}

func deriveHookName(spec parsedHookSpec, event string) string {
	if spec.name != "" {
		return spec.name
	}
	if spec.matcher != "" {
		return event + ":" + spec.matcher
	}
	return event
}

func uniqueHookNameAndID(source, baseName string, usedIDs map[string]int) (string, string) {
	baseID := buildImportCandidateID(source, importCategoryHook, baseName)
	count := usedIDs[baseID]
	usedIDs[baseID] = count + 1
	if count == 0 {
		return baseName, baseID
	}
	suffix := strconv.Itoa(count + 1)
	name := baseName + "-" + suffix
	return name, buildImportCandidateID(source, importCategoryHook, name)
}
