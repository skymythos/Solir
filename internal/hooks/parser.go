package hooks

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type rawHookSpec struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Event      string   `json:"event"`
	Command    string   `json:"command"`
	Args       []string `json:"args"`
	Matcher    string   `json:"matcher"`
	Enabled    *bool    `json:"enabled"`
	TimeoutMs  int32    `json:"timeout_ms"`
	TimeoutCam int32    `json:"timeoutMs"`
	SourcePath string   `json:"source_path"`
	SourceCam  string   `json:"sourcePath"`
	ProjectID  string   `json:"project_id"`
	ProjectCam string   `json:"projectId"`
}

type rawHookDocument struct {
	Hooks []rawHookSpec `json:"hooks"`
}

func LoadProjectHooks(projectID, projectDir string) ([]HookDefinition, string, error) {
	dir := strings.TrimSpace(projectDir)
	if dir == "" {
		return nil, "", nil
	}
	configPath := resolveProjectHookConfigPath(dir)
	if configPath == "" {
		return nil, "", nil
	}
	raw, err := os.ReadFile(configPath)
	if err != nil {
		return nil, configPath, fmt.Errorf("read hook config %s: %w", configPath, err)
	}
	defs, err := ParseConfigBytes(raw, configPath, projectID)
	if err != nil {
		return nil, configPath, err
	}
	return defs, configPath, nil
}

func LoadImportedHooks(solirHome, projectID string) ([]HookDefinition, error) {
	home := strings.TrimSpace(solirHome)
	if home == "" {
		return nil, nil
	}
	importedPath := filepath.Join(home, "meta", "imported_hooks.json")
	raw, err := os.ReadFile(importedPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("read imported hooks %s: %w", importedPath, err)
	}
	specs, err := decodeJSONHookSpecs(raw)
	if err != nil {
		return nil, fmt.Errorf("parse imported hooks %s: %w", importedPath, err)
	}
	defs, err := normalizeHookSpecs(specs, importedPath, "", false)
	if err != nil {
		return nil, fmt.Errorf("normalize imported hooks %s: %w", importedPath, err)
	}
	return filterHooksByProject(defs, projectID), nil
}

func ParseConfigBytes(raw []byte, sourcePath, projectID string) ([]HookDefinition, error) {
	trimmed := bytes.TrimSpace(bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF}))
	if len(trimmed) == 0 {
		return nil, nil
	}
	isJSON := trimmed[0] == '{' || trimmed[0] == '[' || strings.EqualFold(filepath.Ext(sourcePath), ".json")
	if isJSON {
		specs, err := decodeJSONHookSpecs(trimmed)
		if err != nil {
			return nil, fmt.Errorf("parse json hooks %s: %w", sourcePath, err)
		}
		return normalizeHookSpecs(specs, sourcePath, projectID, false)
	}
	specs, err := parseHooksYAML(string(trimmed))
	if err != nil {
		return nil, fmt.Errorf("parse yaml hooks %s: %w", sourcePath, err)
	}
	return normalizeHookSpecs(specs, sourcePath, projectID, false)
}

func resolveProjectHookConfigPath(projectDir string) string {
	for _, name := range []string{"solir.yaml", "solir.yml", "solir.json"} {
		candidate := filepath.Join(projectDir, name)
		info, err := os.Stat(candidate)
		if err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

func decodeJSONHookSpecs(raw []byte) ([]rawHookSpec, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, nil
	}
	if trimmed[0] == '[' {
		var list []rawHookSpec
		if err := json.Unmarshal(trimmed, &list); err != nil {
			return nil, err
		}
		return list, nil
	}
	var doc rawHookDocument
	if err := json.Unmarshal(trimmed, &doc); err != nil {
		return nil, err
	}
	return doc.Hooks, nil
}

func normalizeHookSpecs(specs []rawHookSpec, defaultSourcePath, defaultProjectID string, managed bool) ([]HookDefinition, error) {
	out := make([]HookDefinition, 0, len(specs))
	seen := make(map[string]struct{}, len(specs))
	for idx, spec := range specs {
		def, err := buildHookDefinition(spec, idx, defaultSourcePath, defaultProjectID, managed)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[def.ID]; dup {
			return nil, fmt.Errorf("duplicate hook id %q", def.ID)
		}
		seen[def.ID] = struct{}{}
		out = append(out, def)
	}
	return out, nil
}

func buildHookDefinition(
	spec rawHookSpec,
	idx int,
	defaultSourcePath, defaultProjectID string,
	managed bool,
) (HookDefinition, error) {
	eventKind, ok := ParseHookEventName(spec.Event)
	if !ok {
		return HookDefinition{}, fmt.Errorf("hook[%d] has unsupported event %q", idx, spec.Event)
	}
	cmd := strings.TrimSpace(spec.Command)
	if cmd == "" {
		return HookDefinition{}, fmt.Errorf("hook[%d] command is required", idx)
	}
	id := strings.TrimSpace(spec.ID)
	if id == "" {
		id = fmt.Sprintf("%s-%d", HookEventKindName(eventKind), idx+1)
	}
	name := strings.TrimSpace(spec.Name)
	if name == "" {
		name = id
	}
	enabled := true
	if spec.Enabled != nil {
		enabled = *spec.Enabled
	}
	timeoutMs := spec.TimeoutMs
	if timeoutMs <= 0 {
		timeoutMs = spec.TimeoutCam
	}
	sourcePath := firstNonEmpty(spec.SourcePath, spec.SourceCam, defaultSourcePath)
	projectID := firstNonEmpty(spec.ProjectID, spec.ProjectCam, defaultProjectID)
	matcher := strings.TrimSpace(spec.Matcher)
	args := slices.Clone(spec.Args)
	return HookDefinition{
		ID:            id,
		Name:          name,
		Event:         eventKind,
		Command:       cmd,
		Args:          args,
		Matcher:       matcher,
		SourcePath:    sourcePath,
		ContentSHA256: ComputeHookContentSHA256(eventKind, cmd, args, matcher),
		Managed:       managed,
		Enabled:       enabled,
		TimeoutMs:     timeoutMs,
		ProjectID:     projectID,
	}, nil
}

func filterHooksByProject(defs []HookDefinition, projectID string) []HookDefinition {
	cleanProj := strings.TrimSpace(projectID)
	out := make([]HookDefinition, 0, len(defs))
	for _, def := range defs {
		if cleanProj == "" || def.ProjectID == "" || def.ProjectID == cleanProj {
			out = append(out, def)
		}
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
