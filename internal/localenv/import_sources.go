package localenv

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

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
		mergeMCPFileResults(configSourceClaude, byName, sourcePaths, local, p)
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
		mergeMCPFileResults(configSourceAntigravity, byName, sourcePaths, local, p)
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
		mergeMCPFileResults(entry.source, byName, sourcePaths, local, entry.path)
	}
	zedPath := filepath.Join(userHome, ".config", "zed", "settings.json")
	zedLocal := make(map[string]*DiscoveredMCPServer)
	scanZedMCPFile(zedPath, zedLocal)
	mergeMCPFileResults("zed", byName, sourcePaths, zedLocal, zedPath)
	return buildMCPImportCandidates(configSourceDesktop, byName, sourcePaths)
}

func mergeMCPFileResults(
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
	names := slices.Sorted(maps.Keys(byName))
	out := make([]scannedImportCandidate, 0, len(names))
	for _, name := range names {
		srv := byName[name]
		if srv == nil {
			continue
		}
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
