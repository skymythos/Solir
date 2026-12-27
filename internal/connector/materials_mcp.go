package connector

import (
	"encoding/json"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
)

func scanGlobalMCPs(home string, scrub func(string) string, bundle *MaterialScanBundle, seen map[string]bool) {
	scanJSONMCPConfigFile(filepath.Join(home, ".claude.json"), "claude", "global", "", "", scrub, bundle, seen)
	scanJSONMCPConfigFile(filepath.Join(home, ".claude", "settings.json"), "claude", "global", "", "", scrub, bundle, seen)
	scanCodexTOMLMCP(filepath.Join(home, ".codex", "config.toml"), bundle, seen)
}

type rawJSONMCPConfig struct {
	Type    string            `json:"type"`
	URL     string            `json:"url"`
	Command string            `json:"command"`
	Args    []string          `json:"args"`
	Env     map[string]string `json:"env"`
	Headers map[string]string `json:"headers"`
}

func scanJSONMCPConfigFile(
	path string,
	source string,
	scope string,
	projName string,
	projPath string,
	scrub func(string) string,
	bundle *MaterialScanBundle,
	seen map[string]bool,
) {
	raw, err := readBoundedFile(path, maxMaterialFileBytes)
	if err != nil {
		return
	}
	var parsed struct {
		MCPServers map[string]rawJSONMCPConfig `json:"mcpServers"`
	}
	if json.Unmarshal(raw, &parsed) != nil || len(parsed.MCPServers) == 0 {
		return
	}
	names := make([]string, 0, len(parsed.MCPServers))
	for name := range parsed.MCPServers {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		wireMCP, scrubbedKeys := scrubJSONMCPServer(parsed.MCPServers[name], scrub)
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:          deriveMaterialID("mcp", source, scope, projPath, name),
				Source:      source,
				Name:        clampName(name),
				Scope:       scope,
				ProjectName: projName,
				ProjectPath: projPath,
				Kind:        "mcp",
				MCP:         &wireMCP,
			},
			Preview:           formatMCPPreview(wireMCP),
			ScrubbedKeys:      scrubbedKeys,
			SizeBytes:         256,
			SelectedByDefault: true,
		})
	}
}

func scrubJSONMCPServer(raw rawJSONMCPConfig, scrub func(string) string) (ImportMCPWire, []string) {
	var scrubbed []string
	envNames := sortedMapKeys(raw.Env)
	scrubbed = append(scrubbed, envNames...)
	headerNames, bearerNames := splitHeaderKeyNames(raw.Headers)
	scrubbed = append(scrubbed, headerNames...)
	scrubbed = append(scrubbed, bearerNames...)

	cleanURL, queryNames := stripURLQueryValues(raw.URL)
	scrubbed = append(scrubbed, queryNames...)

	transport := resolveMCPTransport(raw.Type, cleanURL)
	cleanArgs := sanitizeCommandArgs(raw.Args, scrub)

	return ImportMCPWire{
		Transport:         transport,
		URL:               cleanURL,
		HeaderNames:       headerNames,
		BearerHeaderNames: bearerNames,
		QueryNames:        queryNames,
		Command:           strings.TrimSpace(raw.Command),
		Args:              cleanArgs,
		EnvNames:          envNames,
	}, uniqueSortedStrings(scrubbed)
}

func splitHeaderKeyNames(headers map[string]string) ([]string, []string) {
	var regular []string
	var bearer []string
	for k, v := range headers {
		trimmed := strings.TrimSpace(k)
		if trimmed == "" {
			continue
		}
		if strings.EqualFold(trimmed, "authorization") && strings.HasPrefix(strings.ToLower(strings.TrimSpace(v)), "bearer ") {
			bearer = append(bearer, trimmed)
			continue
		}
		regular = append(regular, trimmed)
	}
	slices.Sort(regular)
	slices.Sort(bearer)
	return regular, bearer
}

func stripURLQueryValues(rawURL string) (string, []string) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", nil
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return trimmed, nil
	}
	q := parsed.Query()
	if len(q) == 0 {
		return trimmed, nil
	}
	queryNames := make([]string, 0, len(q))
	for k := range q {
		queryNames = append(queryNames, k)
	}
	slices.Sort(queryNames)
	parsed.RawQuery = ""
	return parsed.String(), queryNames
}

func resolveMCPTransport(declaredType, cleanURL string) string {
	lower := strings.ToLower(strings.TrimSpace(declaredType))
	if lower == "sse" || lower == "http" || lower == "stdio" {
		return lower
	}
	if lower == "streamable_http" || lower == "streamable-http" {
		return "http"
	}
	if cleanURL != "" {
		if strings.Contains(strings.ToLower(cleanURL), "/sse") {
			return "sse"
		}
		return "http"
	}
	return "stdio"
}

func sanitizeCommandArgs(args []string, scrub func(string) string) []string {
	if len(args) == 0 {
		return nil
	}
	out := make([]string, 0, len(args))
	for _, arg := range args {
		cleaned := applyScrub(scrub, arg)
		if eqIdx := strings.IndexByte(cleaned, '='); eqIdx > 0 {
			keyPart := strings.ToLower(cleaned[:eqIdx])
			if strings.Contains(keyPart, "token") || strings.Contains(keyPart, "secret") || strings.Contains(keyPart, "key") || strings.Contains(keyPart, "password") {
				cleaned = cleaned[:eqIdx+1] + "[REDACTED]"
			}
		}
		out = append(out, cleaned)
	}
	return out
}

func scanCodexTOMLMCP(path string, bundle *MaterialScanBundle, seen map[string]bool) {
	raw, err := readBoundedFile(path, maxMaterialFileBytes)
	if err != nil {
		return
	}
	servers := parseCodexTOMLMCPServers(string(raw))
	names := make([]string, 0, len(servers))
	for name := range servers {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		srv := servers[name]
		scrubbed := append([]string(nil), srv.EnvNames...)
		scrubbed = append(scrubbed, srv.HeaderNames...)
		scrubbed = append(scrubbed, srv.BearerHeaderNames...)
		scrubbed = append(scrubbed, srv.QueryNames...)
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:     deriveMaterialID("mcp", "codex", "global", "", name),
				Source: "codex",
				Name:   clampName(name),
				Scope:  "global",
				Kind:   "mcp",
				MCP:    &srv,
			},
			Preview:           formatMCPPreview(srv),
			ScrubbedKeys:      uniqueSortedStrings(scrubbed),
			SizeBytes:         256,
			SelectedByDefault: true,
		})
	}
}

func parseCodexTOMLMCPServers(content string) map[string]ImportMCPWire {
	servers := make(map[string]ImportMCPWire)
	var currentName string
	var currentSub string
	for rawLine := range strings.SplitSeq(content, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			currentName, currentSub = parseCodexMCPHeader(line[1 : len(line)-1])
			ensureCodexServerEntry(servers, currentName)
			continue
		}
		if currentName == "" {
			continue
		}
		servers[currentName] = applyCodexMCPLine(servers[currentName], currentSub, line)
	}
	return servers
}

func ensureCodexServerEntry(servers map[string]ImportMCPWire, name string) {
	if name == "" {
		return
	}
	if _, ok := servers[name]; !ok {
		servers[name] = ImportMCPWire{Transport: "stdio"}
	}
}

func parseCodexMCPHeader(header string) (string, string) {
	trimmed := strings.TrimSpace(header)
	if !strings.HasPrefix(trimmed, "mcp_servers.") {
		return "", ""
	}
	rest := strings.TrimPrefix(trimmed, "mcp_servers.")
	name, sub, _ := strings.Cut(rest, ".")
	return strings.Trim(strings.TrimSpace(name), `"'`), strings.TrimSpace(sub)
}

func applyCodexMCPLine(srv ImportMCPWire, sub, line string) ImportMCPWire {
	key, val, ok := strings.Cut(line, "=")
	if !ok {
		return srv
	}
	k := strings.Trim(strings.TrimSpace(key), `"'`)
	v := strings.TrimSpace(val)
	if sub == "env" {
		srv.EnvNames = uniqueSortedStrings(append(srv.EnvNames, k))
		return srv
	}
	if sub == "http_headers" || sub == "env_http_headers" {
		if strings.EqualFold(k, "authorization") {
			srv.BearerHeaderNames = uniqueSortedStrings(append(srv.BearerHeaderNames, k))
		} else {
			srv.HeaderNames = uniqueSortedStrings(append(srv.HeaderNames, k))
		}
		return srv
	}
	switch k {
	case "command":
		srv.Command = strings.Trim(v, `"'`)
	case "url":
		cleanURL, queryNames := stripURLQueryValues(strings.Trim(v, `"'`))
		srv.URL = cleanURL
		srv.QueryNames = queryNames
		srv.Transport = resolveMCPTransport("", cleanURL)
	}
	return srv
}

func formatMCPPreview(mcp ImportMCPWire) string {
	if mcp.URL != "" {
		return mcp.Transport + " " + mcp.URL
	}
	return mcp.Transport + " " + mcp.Command
}
