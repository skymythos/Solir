package localenv

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	configSourceClaude      = "claude"
	configSourceCodex       = "codex"
	configSourceAntigravity = "antigravity"
	configSourceDesktop     = "desktop"
	importCategoryAgentsMD  = "agents_md"
	importCategoryMCPServer = "mcp_server"
	importCategorySkill     = "skill"
	importCategoryHook      = "hook"
	importCategoryMemory    = "memory"

	maxImportPreviewRunes = 160
	maxMemoryImportFiles  = 50
	maxImportFileBytes    = 2 << 20
	defaultSkillDescText  = "Discovered from local skill directory following SKILL.md"
)

type scannedImportCandidate struct {
	proto      *clefpb.ConfigImportCandidate
	rawContent []byte
	hook       *importedHookRecord
}

type importedConfigManifest struct {
	Version int                             `json:"version"`
	Entries map[string]importedConfigRecord `json:"entries"`
}

type importedConfigRecord struct {
	ID            string `json:"id"`
	Source        string `json:"source"`
	Category      string `json:"category"`
	Name          string `json:"name"`
	SourcePath    string `json:"sourcePath"`
	TargetPath    string `json:"targetPath,omitempty"`
	ContentSHA256 string `json:"contentSha256"`
	ImportedAt    string `json:"importedAt"`
}

type importedHookRecord struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Event      string   `json:"event"`
	Command    string   `json:"command"`
	Args       []string `json:"args"`
	Matcher    string   `json:"matcher,omitempty"`
	SourcePath string   `json:"sourcePath"`
	Enabled    bool     `json:"enabled"`
}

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

type tomlHookSectionKind int

const (
	tomlSectionNone tomlHookSectionKind = iota
	tomlSectionHookMap
	tomlSectionHookEntry
)

func PreviewConfigImport(
	userHome, solirHome string,
	sources []string,
	grant sandbox.DiscoveryGrant,
) *clefpb.ConfigImportPreviewResponse {
	resp, _ := scanConfigImport(userHome, solirHome, sources, grant)
	return resp
}

func ApplyConfigImport(
	userHome, solirHome, targetProjectDir string,
	candidateIDs []string,
	grant sandbox.DiscoveryGrant,
) (*clefpb.ConfigImportApplyResponse, error) {
	if !grant.Valid() {
		return nil, errors.New("host discovery grant is required to import local CLI configs")
	}
	cleanUserHome := strings.TrimSpace(userHome)
	if cleanUserHome == "" {
		return nil, errors.New("user home directory is required to import local CLI configs")
	}
	cleanSolirHome := strings.TrimSpace(solirHome)
	if cleanSolirHome == "" {
		return nil, errors.New("solir home directory is required to import local CLI configs")
	}
	cleanTargetDir := strings.TrimSpace(targetProjectDir)

	preview, scanned := scanConfigImport(cleanUserHome, cleanSolirHome, nil, grant)
	if !preview.DiscoveryGranted {
		return nil, errors.New("host discovery grant is required to import local CLI configs")
	}
	manifest, err := loadImportedConfigManifestStrict(cleanSolirHome)
	if err != nil {
		return nil, err
	}
	hooks, err := loadImportedHooksStrict(cleanSolirHome)
	if err != nil {
		return nil, err
	}
	selected, skippedCount, warnings := selectImportCandidates(scanned, candidateIDs, cleanTargetDir)

	resp, hooksDirty, manifestDirty, err := applySelectedCandidates(
		selected, cleanSolirHome, cleanTargetDir, &manifest, &hooks, skippedCount, warnings,
	)
	if err != nil {
		return nil, err
	}
	if err := persistImportState(cleanSolirHome, manifest, manifestDirty, hooks, hooksDirty); err != nil {
		return nil, err
	}
	return resp, nil
}

func applySelectedCandidates(
	selected []scannedImportCandidate,
	solirHome, targetProjectDir string,
	manifest *importedConfigManifest,
	hooks *[]importedHookRecord,
	skippedCount int32,
	warnings []string,
) (*clefpb.ConfigImportApplyResponse, bool, bool, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	var importedCount int32
	importedIDs := make([]string, 0, len(selected))
	hooksDirty := false
	manifestDirty := false

	for _, item := range selected {
		targetPath, warnMsg, err := applySingleImportCandidate(item, solirHome, targetProjectDir, hooks)
		if err != nil {
			return nil, false, false, err
		}
		if warnMsg != "" {
			warnings = append(warnings, warnMsg)
		}
		if item.proto.Category == importCategoryHook {
			hooksDirty = true
		}
		manifest.Entries[item.proto.Id] = importedConfigRecord{
			ID:            item.proto.Id,
			Source:        item.proto.Source,
			Category:      item.proto.Category,
			Name:          item.proto.Name,
			SourcePath:    item.proto.SourcePath,
			TargetPath:    targetPath,
			ContentSHA256: item.proto.ContentSha256,
			ImportedAt:    now,
		}
		manifestDirty = true
		importedIDs = append(importedIDs, item.proto.Id)
		importedCount++
	}

	resp := &clefpb.ConfigImportApplyResponse{
		ImportedCount: importedCount,
		SkippedCount:  skippedCount,
		ImportedIds:   importedIDs,
		Warnings:      warnings,
	}
	return resp, hooksDirty, manifestDirty, nil
}

func persistImportState(
	solirHome string,
	manifest importedConfigManifest,
	manifestDirty bool,
	hooks []importedHookRecord,
	hooksDirty bool,
) error {
	if hooksDirty {
		rawHooks, err := marshalPrettyJSON(hooks)
		if err != nil {
			return fmt.Errorf("marshal imported hooks: %w", err)
		}
		if err := writeFileAtomic0600(importedHooksPath(solirHome), rawHooks); err != nil {
			return fmt.Errorf("write imported hooks: %w", err)
		}
	}
	if manifestDirty {
		rawManifest, err := marshalPrettyJSON(manifest)
		if err != nil {
			return fmt.Errorf("marshal imported configs: %w", err)
		}
		if err := writeFileAtomic0600(importedConfigsPath(solirHome), rawManifest); err != nil {
			return fmt.Errorf("write imported configs: %w", err)
		}
	}
	return nil
}

func scanConfigImport(
	userHome, solirHome string,
	sources []string,
	grant sandbox.DiscoveryGrant,
) (*clefpb.ConfigImportPreviewResponse, []scannedImportCandidate) {
	cleanUserHome := strings.TrimSpace(userHome)
	if !grant.Valid() || cleanUserHome == "" {
		return &clefpb.ConfigImportPreviewResponse{DiscoveryGranted: false}, nil
	}
	activeSources := normalizeImportSources(sources)
	manifest := loadImportedConfigManifest(strings.TrimSpace(solirHome))

	var scanned []scannedImportCandidate
	for _, src := range activeSources {
		switch src {
		case configSourceClaude:
			scanned = append(scanned, scanClaudeImportCandidates(cleanUserHome)...)
		case configSourceCodex:
			scanned = append(scanned, scanCodexImportCandidates(cleanUserHome)...)
		case configSourceAntigravity:
			scanned = append(scanned, scanAntigravityImportCandidates(cleanUserHome)...)
		case configSourceDesktop:
			scanned = append(scanned, scanDesktopIDEImportCandidates(cleanUserHome)...)
		}
	}
	slices.SortFunc(scanned, compareImportCandidates)

	protos := make([]*clefpb.ConfigImportCandidate, 0, len(scanned))
	for i := range scanned {
		cand := scanned[i].proto
		if rec, ok := manifest.Entries[cand.Id]; ok && rec.ContentSHA256 == cand.ContentSha256 {
			cand.AlreadyImported = true
		}
		protos = append(protos, cand)
	}
	return &clefpb.ConfigImportPreviewResponse{
		Candidates:       protos,
		DiscoveryGranted: true,
	}, scanned
}

func scanClaudeImportCandidates(userHome string) []scannedImportCandidate {
	var out []scannedImportCandidate
	agentsPath := filepath.Join(userHome, ".claude", "CLAUDE.md")
	if cand, ok := scanAgentsMDCandidate(configSourceClaude, agentsPath, "CLAUDE.md"); ok {
		out = append(out, cand)
	}
	out = append(out, scanClaudeMCPCandidates(userHome)...)
	out = append(out, scanSkillImportCandidates(configSourceClaude, filepath.Join(userHome, ".claude", "skills"))...)
	out = append(out, scanClaudeHookCandidates(userHome)...)
	out = append(out, scanClaudeMemoryCandidates(userHome)...)
	return out
}

func scanCodexImportCandidates(userHome string) []scannedImportCandidate {
	var out []scannedImportCandidate
	agentsPath := filepath.Join(userHome, ".codex", "AGENTS.md")
	if cand, ok := scanAgentsMDCandidate(configSourceCodex, agentsPath, "AGENTS.md"); ok {
		out = append(out, cand)
	}
	out = append(out, scanCodexMCPCandidates(userHome)...)
	out = append(out, scanSkillImportCandidates(configSourceCodex, filepath.Join(userHome, ".codex", "skills"))...)
	out = append(out, scanCodexHookCandidates(userHome)...)
	return out
}

func scanAgentsMDCandidate(source, path, name string) (scannedImportCandidate, bool) {
	raw, ok := readBoundedFile(path)
	if !ok {
		return scannedImportCandidate{}, false
	}
	cand := &clefpb.ConfigImportCandidate{
		Id:            buildImportCandidateID(source, importCategoryAgentsMD, name),
		Source:        source,
		Category:      importCategoryAgentsMD,
		Name:          name,
		SourcePath:    path,
		Preview:       formatImportPreview(string(raw)),
		ContentSha256: auth.ComputeContentSHA256(raw),
	}
	return scannedImportCandidate{proto: cand, rawContent: raw}, true
}

func scanClaudeMCPCandidates(userHome string) []scannedImportCandidate {
	paths := []string{
		filepath.Join(userHome, ".claude.json"),
		filepath.Join(userHome, ".claude", "settings.json"),
		filepath.Join(userHome, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
		filepath.Join(userHome, ".config", "Claude", "claude_desktop_config.json"),
	}
	byName := make(map[string]*DiscoveredMCPServer)
	sourcePaths := make(map[string]string)
	for _, p := range paths {
		local := make(map[string]*DiscoveredMCPServer)
		scanJSONMCPFile(p, configSourceClaude, local)
		mergeMCPFileResults(byName, sourcePaths, local, p)
	}
	return buildMCPImportCandidates(configSourceClaude, byName, sourcePaths)
}

func scanAntigravityImportCandidates(userHome string) []scannedImportCandidate {
	var out []scannedImportCandidate
	for _, ruleFile := range []string{"GEMINI.md", "AGENTS.md"} {
		rulePath := filepath.Join(userHome, ".gemini", "config", ruleFile)
		if cand, ok := scanAgentsMDCandidate(configSourceAntigravity, rulePath, ruleFile); ok {
			out = append(out, cand)
		}
	}
	out = append(out, scanAntigravityMCPCandidates(userHome)...)
	out = append(out, scanAntigravitySkillCandidates(userHome)...)
	out = append(out, scanAntigravityHookCandidates(userHome)...)
	return out
}

func scanAntigravityMCPCandidates(userHome string) []scannedImportCandidate {
	paths := []string{
		filepath.Join(userHome, ".gemini", "config", "mcp_config.json"),
		filepath.Join(userHome, ".gemini", "antigravity-cli", "settings.json"),
		filepath.Join(userHome, ".gemini", "settings.json"),
	}
	byName := make(map[string]*DiscoveredMCPServer)
	sourcePaths := make(map[string]string)
	for _, p := range paths {
		local := make(map[string]*DiscoveredMCPServer)
		scanJSONMCPFile(p, configSourceAntigravity, local)
		mergeMCPFileResultsWithSource(configSourceAntigravity, byName, sourcePaths, local, p)
	}
	return buildMCPImportCandidates(configSourceAntigravity, byName, sourcePaths)
}

func scanAntigravitySkillCandidates(userHome string) []scannedImportCandidate {
	out := scanSkillImportCandidates(configSourceAntigravity, filepath.Join(userHome, ".gemini", "config", "skills"))
	seenIDs := make(map[string]bool, len(out))
	for _, item := range out {
		seenIDs[item.proto.Id] = true
	}
	pluginsDir := filepath.Join(userHome, ".gemini", "config", "plugins")
	entries, err := os.ReadDir(pluginsDir)
	if err != nil {
		return out
	}
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		pluginSkills := scanSkillImportCandidates(configSourceAntigravity, filepath.Join(pluginsDir, entry.Name(), "skills"))
		for _, item := range pluginSkills {
			if seenIDs[item.proto.Id] {
				continue
			}
			seenIDs[item.proto.Id] = true
			out = append(out, item)
		}
	}
	return out
}

func scanAntigravityHookCandidates(userHome string) []scannedImportCandidate {
	var specs []parsedHookSpec
	for _, path := range []string{
		filepath.Join(userHome, ".gemini", "config", "hooks.json"),
		filepath.Join(userHome, ".gemini", "antigravity-cli", "hooks.json"),
	} {
		if raw, ok := readBoundedFile(path); ok {
			specs = append(specs, parseCodexHooksJSONFile(raw, path)...)
		}
	}
	return buildHookImportCandidates(configSourceAntigravity, specs)
}

func scanDesktopIDEImportCandidates(userHome string) []scannedImportCandidate {
	byName := make(map[string]*DiscoveredMCPServer)
	sourcePaths := make(map[string]string)
	jsonPaths := []struct {
		path   string
		source string
	}{
		{path: filepath.Join(userHome, ".cursor", "mcp.json"), source: "cursor"},
		{path: filepath.Join(userHome, ".codeium", "windsurf", "mcp_config.json"), source: "windsurf"},
	}
	for _, entry := range jsonPaths {
		local := make(map[string]*DiscoveredMCPServer)
		scanJSONMCPFile(entry.path, entry.source, local)
		mergeMCPFileResultsWithSource(entry.source, byName, sourcePaths, local, entry.path)
	}
	zedPath := filepath.Join(userHome, ".config", "zed", "settings.json")
	zedLocal := make(map[string]*DiscoveredMCPServer)
	scanZedMCPFile(zedPath, zedLocal)
	mergeMCPFileResultsWithSource("zed", byName, sourcePaths, zedLocal, zedPath)
	return buildMCPImportCandidates(configSourceDesktop, byName, sourcePaths)
}

func mergeMCPFileResults(
	byName map[string]*DiscoveredMCPServer,
	sourcePaths map[string]string,
	local map[string]*DiscoveredMCPServer,
	filePath string,
) {
	mergeMCPFileResultsWithSource(configSourceClaude, byName, sourcePaths, local, filePath)
}

func mergeMCPFileResultsWithSource(
	source string,
	byName map[string]*DiscoveredMCPServer,
	sourcePaths map[string]string,
	local map[string]*DiscoveredMCPServer,
	filePath string,
) {
	for name, srv := range local {
		mergeDiscoveredMCP(byName, srv.Name, srv.Command, srv.URL, srv.Args, source)
		if _, exists := sourcePaths[name]; !exists {
			sourcePaths[name] = filePath
		}
	}
}

func scanCodexMCPCandidates(userHome string) []scannedImportCandidate {
	cfgPath := filepath.Join(userHome, ".codex", "config.toml")
	byName := make(map[string]*DiscoveredMCPServer)
	scanCodexMCPFile(cfgPath, byName)
	sourcePaths := make(map[string]string, len(byName))
	for name := range byName {
		sourcePaths[name] = cfgPath
	}
	return buildMCPImportCandidates(configSourceCodex, byName, sourcePaths)
}

func buildMCPImportCandidates(
	source string,
	byName map[string]*DiscoveredMCPServer,
	sourcePaths map[string]string,
) []scannedImportCandidate {
	names := make([]string, 0, len(byName))
	for name := range byName {
		names = append(names, name)
	}
	slices.Sort(names)

	out := make([]scannedImportCandidate, 0, len(names))
	for _, name := range names {
		srv := byName[name]
		payload, err := json.Marshal(srv)
		if err != nil {
			continue
		}
		cand := &clefpb.ConfigImportCandidate{
			Id:            buildImportCandidateID(source, importCategoryMCPServer, srv.Name),
			Source:        source,
			Category:      importCategoryMCPServer,
			Name:          srv.Name,
			SourcePath:    sourcePaths[name],
			Preview:       formatMCPPreview(srv),
			ContentSha256: auth.ComputeContentSHA256(payload),
		}
		out = append(out, scannedImportCandidate{proto: cand, rawContent: payload})
	}
	return out
}

func scanSkillImportCandidates(source, skillsDir string) []scannedImportCandidate {
	entries, err := os.ReadDir(skillsDir)
	if err != nil {
		return nil
	}
	seenIDs := make(map[string]bool)
	out := make([]scannedImportCandidate, 0, len(entries))
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		item, ok := loadSkillImportCandidate(source, skillsDir, entry)
		if !ok || seenIDs[item.proto.Id] {
			continue
		}
		seenIDs[item.proto.Id] = true
		out = append(out, item)
	}
	return out
}

func loadSkillImportCandidate(source, skillsDir string, entry os.DirEntry) (scannedImportCandidate, bool) {
	if entry.IsDir() {
		skillPath := filepath.Join(skillsDir, entry.Name(), "SKILL.md")
		return buildSkillCandidateFromFile(source, entry.Name(), skillPath)
	}
	if !strings.EqualFold(filepath.Ext(entry.Name()), ".md") {
		return scannedImportCandidate{}, false
	}
	fallback := strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name()))
	return buildSkillCandidateFromFile(source, fallback, filepath.Join(skillsDir, entry.Name()))
}

func buildSkillCandidateFromFile(source, fallbackName, skillPath string) (scannedImportCandidate, bool) {
	raw, ok := readBoundedFile(skillPath)
	if !ok {
		return scannedImportCandidate{}, false
	}
	name, desc := parseSkillFrontmatter(fallbackName, string(raw))
	cand := &clefpb.ConfigImportCandidate{
		Id:            buildImportCandidateID(source, importCategorySkill, name),
		Source:        source,
		Category:      importCategorySkill,
		Name:          name,
		SourcePath:    skillPath,
		Preview:       formatSkillPreview(desc, raw),
		ContentSha256: auth.ComputeContentSHA256(raw),
	}
	return scannedImportCandidate{proto: cand, rawContent: raw}, true
}

func scanClaudeMemoryCandidates(userHome string) []scannedImportCandidate {
	projectsDir := filepath.Join(userHome, ".claude", "projects")
	projects, err := os.ReadDir(projectsDir)
	if err != nil {
		return nil
	}
	out := make([]scannedImportCandidate, 0)
	for _, proj := range projects {
		if len(out) >= maxMemoryImportFiles {
			break
		}
		if !proj.IsDir() || strings.HasPrefix(proj.Name(), ".") {
			continue
		}
		memDir := filepath.Join(projectsDir, proj.Name(), "memory")
		out = appendProjectMemoryCandidates(out, proj.Name(), memDir)
	}
	return out
}

func appendProjectMemoryCandidates(
	dst []scannedImportCandidate,
	projectName, memDir string,
) []scannedImportCandidate {
	entries, err := os.ReadDir(memDir)
	if err != nil {
		return dst
	}
	for _, entry := range entries {
		if len(dst) >= maxMemoryImportFiles {
			break
		}
		if entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		if !strings.EqualFold(filepath.Ext(entry.Name()), ".md") {
			continue
		}
		fullPath := filepath.Join(memDir, entry.Name())
		raw, ok := readBoundedFile(fullPath)
		if !ok {
			continue
		}
		name := projectName + "/" + entry.Name()
		cand := &clefpb.ConfigImportCandidate{
			Id:            buildImportCandidateID(configSourceClaude, importCategoryMemory, name),
			Source:        configSourceClaude,
			Category:      importCategoryMemory,
			Name:          name,
			SourcePath:    fullPath,
			Preview:       formatImportPreview(string(raw)),
			ContentSha256: auth.ComputeContentSHA256(raw),
		}
		dst = append(dst, scannedImportCandidate{proto: cand, rawContent: raw})
	}
	return dst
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

func selectImportCandidates(
	scanned []scannedImportCandidate,
	candidateIDs []string,
	targetProjectDir string,
) ([]scannedImportCandidate, int32, []string) {
	if len(candidateIDs) == 0 {
		return selectUnimportedCandidates(scanned)
	}
	byID := make(map[string]scannedImportCandidate, len(scanned))
	for _, item := range scanned {
		byID[item.proto.Id] = item
	}
	requested := make(map[string]bool, len(candidateIDs))
	var skipped int32
	var warnings []string
	for _, rawID := range candidateIDs {
		id := strings.TrimSpace(rawID)
		if id == "" || requested[id] {
			continue
		}
		requested[id] = true
		if _, exists := byID[id]; !exists {
			skipped++
			warnings = append(warnings, fmt.Sprintf("import candidate %s not found", id))
		}
	}
	selected := make([]scannedImportCandidate, 0, len(requested))
	for _, item := range scanned {
		if !requested[item.proto.Id] {
			continue
		}
		if item.proto.AlreadyImported && !needsProjectMarkdownCopy(item, targetProjectDir) {
			skipped++
			continue
		}
		selected = append(selected, item)
	}
	return selected, skipped, warnings
}

func selectUnimportedCandidates(scanned []scannedImportCandidate) ([]scannedImportCandidate, int32, []string) {
	selected := make([]scannedImportCandidate, 0, len(scanned))
	var skipped int32
	for _, item := range scanned {
		if item.proto.AlreadyImported {
			skipped++
			continue
		}
		selected = append(selected, item)
	}
	return selected, skipped, nil
}

func needsProjectMarkdownCopy(item scannedImportCandidate, targetProjectDir string) bool {
	if targetProjectDir == "" {
		return false
	}
	cat := item.proto.Category
	if cat != importCategoryAgentsMD && cat != importCategoryMemory {
		return false
	}
	dest := filepath.Join(targetProjectDir, ".solir", "imported", sanitizedMarkdownFileName(item.proto.Name))
	existing, ok := readBoundedFile(dest)
	if !ok {
		return true
	}
	return auth.ComputeContentSHA256(existing) != item.proto.ContentSha256
}

func applySingleImportCandidate(
	item scannedImportCandidate,
	solirHome, targetProjectDir string,
	hooks *[]importedHookRecord,
) (string, string, error) {
	switch item.proto.Category {
	case importCategoryAgentsMD, importCategoryMemory:
		targetPath, err := copyImportedMarkdown(item, solirHome, targetProjectDir)
		return targetPath, "", err
	case importCategorySkill, importCategoryMCPServer:
		return importedConfigsPath(solirHome), "", nil
	case importCategoryHook:
		if item.hook == nil {
			return "", "", fmt.Errorf("hook candidate %s is missing hook specification", item.proto.Id)
		}
		upsertImportedHook(hooks, *item.hook)
		warning := fmt.Sprintf("imported hook %s requires explicit trust approval before execution", item.proto.Name)
		return importedHooksPath(solirHome), warning, nil
	default:
		return "", "", fmt.Errorf("unsupported import category %q", item.proto.Category)
	}
}

func copyImportedMarkdown(item scannedImportCandidate, solirHome, targetProjectDir string) (string, error) {
	fileName := sanitizedMarkdownFileName(item.proto.Name)
	solirDest := filepath.Join(solirHome, "imported", item.proto.Source, item.proto.Category, fileName)
	if err := writeFileAtomic0600(solirDest, item.rawContent); err != nil {
		return "", fmt.Errorf("write imported markdown %s: %w", solirDest, err)
	}
	if targetProjectDir == "" {
		return solirDest, nil
	}
	projectDest := filepath.Join(targetProjectDir, ".solir", "imported", fileName)
	if err := writeFileAtomic0600(projectDest, item.rawContent); err != nil {
		return "", fmt.Errorf("write project imported markdown %s: %w", projectDest, err)
	}
	return solirDest, nil
}

func upsertImportedHook(hooks *[]importedHookRecord, rec importedHookRecord) {
	for i := range *hooks {
		if (*hooks)[i].ID == rec.ID {
			(*hooks)[i] = rec
			return
		}
	}
	*hooks = append(*hooks, rec)
}

func loadImportedConfigManifest(solirHome string) importedConfigManifest {
	empty := importedConfigManifest{
		Version: 1,
		Entries: make(map[string]importedConfigRecord),
	}
	if solirHome == "" {
		return empty
	}
	manifest, err := loadImportedConfigManifestStrict(solirHome)
	if err != nil {
		return empty
	}
	return manifest
}

func loadImportedConfigManifestStrict(solirHome string) (importedConfigManifest, error) {
	manifest := importedConfigManifest{
		Version: 1,
		Entries: make(map[string]importedConfigRecord),
	}
	raw, err := os.ReadFile(importedConfigsPath(solirHome))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return manifest, nil
		}
		return manifest, fmt.Errorf("read imported configs manifest: %w", err)
	}
	if strings.TrimSpace(string(raw)) == "" {
		return manifest, nil
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return manifest, fmt.Errorf("parse imported configs manifest: %w", err)
	}
	if manifest.Version == 0 {
		manifest.Version = 1
	}
	if manifest.Entries == nil {
		manifest.Entries = make(map[string]importedConfigRecord)
	}
	return manifest, nil
}

func loadImportedHooksStrict(solirHome string) ([]importedHookRecord, error) {
	raw, err := os.ReadFile(importedHooksPath(solirHome))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []importedHookRecord{}, nil
		}
		return nil, fmt.Errorf("read imported hooks: %w", err)
	}
	if strings.TrimSpace(string(raw)) == "" {
		return []importedHookRecord{}, nil
	}
	var hooks []importedHookRecord
	if err := json.Unmarshal(raw, &hooks); err != nil {
		return nil, fmt.Errorf("parse imported hooks: %w", err)
	}
	return hooks, nil
}

func importedConfigsPath(solirHome string) string {
	return filepath.Join(solirHome, "meta", "imported_configs.json")
}

func importedHooksPath(solirHome string) string {
	return filepath.Join(solirHome, "meta", "imported_hooks.json")
}

func normalizeImportSources(sources []string) []string {
	if len(sources) == 0 {
		return []string{configSourceClaude, configSourceCodex, configSourceAntigravity, configSourceDesktop}
	}
	seen := make(map[string]bool, 4)
	out := make([]string, 0, 4)
	for _, raw := range sources {
		src := strings.ToLower(strings.TrimSpace(raw))
		switch src {
		case configSourceClaude, configSourceCodex, configSourceAntigravity, configSourceDesktop:
		default:
			continue
		}
		if seen[src] {
			continue
		}
		seen[src] = true
		out = append(out, src)
	}
	return out
}

func compareImportCandidates(a, b scannedImportCandidate) int {
	if c := strings.Compare(a.proto.Source, b.proto.Source); c != 0 {
		return c
	}
	if c := strings.Compare(a.proto.Category, b.proto.Category); c != 0 {
		return c
	}
	if c := strings.Compare(a.proto.Name, b.proto.Name); c != 0 {
		return c
	}
	return strings.Compare(a.proto.Id, b.proto.Id)
}

func buildImportCandidateID(source, category, name string) string {
	slug := sanitizeID(name)
	if slug == "" {
		slug = "item"
	}
	return fmt.Sprintf("import:%s:%s:%s", source, category, slug)
}

func sanitizedMarkdownFileName(name string) string {
	trimmed := name
	if strings.EqualFold(filepath.Ext(trimmed), ".md") {
		trimmed = trimmed[:len(trimmed)-3]
	}
	slug := sanitizeID(trimmed)
	if slug == "" {
		slug = "imported"
	}
	return slug + ".md"
}

func formatImportPreview(raw string) string {
	single := strings.Join(strings.Fields(raw), " ")
	if single == "" {
		return ""
	}
	runes := []rune(single)
	if len(runes) <= maxImportPreviewRunes {
		return single
	}
	return string(runes[:maxImportPreviewRunes-3]) + "..."
}

func formatMCPPreview(srv *DiscoveredMCPServer) string {
	if srv.URL != "" {
		return formatImportPreview(srv.SourceType + ": " + srv.URL)
	}
	parts := make([]string, 0, 1+len(srv.Args))
	if srv.Command != "" {
		parts = append(parts, srv.Command)
	}
	parts = append(parts, srv.Args...)
	if len(parts) == 0 {
		return formatImportPreview(srv.SourceType + ": " + srv.Name)
	}
	return formatImportPreview(strings.Join(parts, " "))
}

func formatSkillPreview(desc string, raw []byte) string {
	if desc != "" && desc != defaultSkillDescText {
		return formatImportPreview(desc)
	}
	if preview := formatImportPreview(string(raw)); preview != "" {
		return preview
	}
	return formatImportPreview(desc)
}

func formatHookPreview(event, command string, args []string) string {
	parts := make([]string, 0, 1+len(args))
	parts = append(parts, command)
	parts = append(parts, args...)
	return formatImportPreview(event + ": " + strings.Join(parts, " "))
}

func readBoundedFile(path string) ([]byte, bool) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false
	}
	defer func() {
		_ = f.Close()
	}()
	info, err := f.Stat()
	if err != nil || info.IsDir() || info.Size() > maxImportFileBytes {
		return nil, false
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxImportFileBytes+1))
	if err != nil || len(raw) > maxImportFileBytes {
		return nil, false
	}
	return raw, true
}

func writeFileAtomic0600(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(dir, ".solir-import-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmpFile.Chmod(0o600); err != nil {
		return err
	}
	if _, err := tmpFile.Write(data); err != nil {
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	committed = true
	return nil
}

func marshalPrettyJSON(v any) ([]byte, error) {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(raw, '\n'), nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func cleanStringSlice(in []string) []string {
	out := make([]string, 0, len(in))
	for _, item := range in {
		if trimmed := strings.TrimSpace(item); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func stripTOMLInlineComment(s string) string {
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
		if ch == '#' {
			return strings.TrimSpace(s[:i])
		}
	}
	return strings.TrimSpace(s)
}

func unquoteTOMLString(raw string) string {
	cleaned := stripTOMLInlineComment(raw)
	if len(cleaned) >= 2 && cleaned[0] == '"' && cleaned[len(cleaned)-1] == '"' {
		if unquoted, err := strconv.Unquote(cleaned); err == nil {
			return strings.TrimSpace(unquoted)
		}
		return strings.TrimSpace(cleaned[1 : len(cleaned)-1])
	}
	if len(cleaned) >= 2 && cleaned[0] == '\'' && cleaned[len(cleaned)-1] == '\'' {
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
	var out []string
	var inQuote byte
	escaped := false
	start := 0
	for i := 0; i < len(inner); i++ {
		ch := inner[i]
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
		if ch == ',' {
			out = append(out, inner[start:i])
			start = i + 1
		}
	}
	out = append(out, inner[start:])
	return out
}
