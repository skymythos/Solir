package localenv

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

// DiscoveredMCPServer represents an MCP server discovered read-only from local CLI configs.
type DiscoveredMCPServer struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	SourceType string   `json:"sourceType"` // "local_mcp" | "remote_mcp"
	Command    string   `json:"command,omitempty"`
	Args       []string `json:"args,omitempty"`
	URL        string   `json:"url,omitempty"`
	Enabled    bool     `json:"enabled"`
	Source     string   `json:"source"`
}

type rawJSONMCPServer struct {
	Command string   `json:"command"`
	Args    []string `json:"args"`
	URL     string   `json:"url"`
}

func ScanMCPServers(homeDir string, grant sandbox.DiscoveryGrant) []DiscoveredMCPServer {
	cleanHome := strings.TrimSpace(homeDir)
	if !grant.Valid() || cleanHome == "" {
		return nil
	}
	byName := map[string]*DiscoveredMCPServer{}

	scanJSONMCPFile(filepath.Join(cleanHome, ".claude.json"), "claude", byName)
	scanJSONMCPFile(filepath.Join(cleanHome, ".claude", "settings.json"), "claude", byName)
	scanJSONMCPFile(filepath.Join(cleanHome, ".gemini", "settings.json"), "gemini", byName)
	scanCodexMCPFile(filepath.Join(cleanHome, ".codex", "config.toml"), byName)

	out := make([]DiscoveredMCPServer, 0, len(byName))
	for _, item := range byName {
		out = append(out, *item)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Name < out[j].Name
	})
	return out
}

func mergeDiscoveredMCP(
	byName map[string]*DiscoveredMCPServer,
	name, command, url string,
	args []string,
	source string,
) {
	cleanName := strings.TrimSpace(name)
	if cleanName == "" {
		return
	}
	sourceType := "local_mcp"
	if strings.TrimSpace(url) != "" {
		sourceType = "remote_mcp"
	}
	existing, ok := byName[cleanName]
	if !ok {
		byName[cleanName] = &DiscoveredMCPServer{
			ID:         "mcp-" + sanitizeID(cleanName),
			Name:       cleanName,
			SourceType: sourceType,
			Command:    strings.TrimSpace(command),
			Args:       args,
			URL:        strings.TrimSpace(url),
			Enabled:    true,
			Source:     source,
		}
		return
	}
	if existing.Command == "" && command != "" {
		existing.Command = strings.TrimSpace(command)
	}
	if len(existing.Args) == 0 && len(args) > 0 {
		existing.Args = args
	}
	if existing.URL == "" && url != "" {
		existing.URL = strings.TrimSpace(url)
		existing.SourceType = "remote_mcp"
	}
	if !strings.Contains(existing.Source, source) {
		existing.Source = existing.Source + ", " + source
	}
}

func scanJSONMCPFile(path, source string, byName map[string]*DiscoveredMCPServer) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var parsed struct {
		MCPServers map[string]rawJSONMCPServer `json:"mcpServers"`
	}
	if json.Unmarshal(raw, &parsed) != nil || len(parsed.MCPServers) == 0 {
		return
	}
	for name, cfg := range parsed.MCPServers {
		mergeDiscoveredMCP(byName, name, cfg.Command, cfg.URL, cfg.Args, source)
	}
}

func parseCodexMCPSectionHeader(trimmed string) (string, bool) {
	if !strings.HasPrefix(trimmed, "[") || !strings.HasSuffix(trimmed, "]") {
		return "", false
	}
	section := strings.TrimSuffix(strings.TrimPrefix(trimmed, "["), "]")
	if !strings.HasPrefix(section, "mcp_servers.") {
		return "", true
	}
	rest := strings.TrimPrefix(section, "mcp_servers.")
	if strings.Contains(rest, ".") {
		return "", true
	}
	return strings.Trim(rest, `" '`), true
}

func scanCodexMCPFile(path string, byName map[string]*DiscoveredMCPServer) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var currentName, currentCmd, currentURL string
	flush := func() {
		if currentName != "" {
			mergeDiscoveredMCP(byName, currentName, currentCmd, currentURL, nil, "codex")
		}
		currentName, currentCmd, currentURL = "", "", ""
	}
	for line := range strings.SplitSeq(string(raw), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if nextName, isHeader := parseCodexMCPSectionHeader(trimmed); isHeader {
			flush()
			currentName = nextName
			continue
		}
		k, v, ok := strings.Cut(trimmed, "=")
		if currentName == "" || !ok {
			continue
		}
		val := strings.Trim(strings.TrimSpace(v), `"'`)
		switch strings.TrimSpace(k) {
		case "command":
			currentCmd = val
		case "url":
			currentURL = val
		}
	}
	flush()
}
