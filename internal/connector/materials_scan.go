package connector

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	maxMaterialItems         = 256
	maxMaterialPreviewRunes  = 160
	maxMaterialFileBytes     = 2 << 20
	maxSkillArchiveFiles     = 256
	maxSessionExportMessages = 200
)

type ImportMCPWire struct {
	Transport         string   `json:"transport"`
	URL               string   `json:"url,omitempty"`
	HeaderNames       []string `json:"headerNames,omitempty"`
	BearerHeaderNames []string `json:"bearerHeaderNames,omitempty"`
	QueryNames        []string `json:"queryNames,omitempty"`
	Command           string   `json:"command,omitempty"`
	Args              []string `json:"args,omitempty"`
	EnvNames          []string `json:"envNames,omitempty"`
	Issue             string   `json:"issue,omitempty"`
}

type ImportSessionMessageWire struct {
	Role      string `json:"role"`
	Text      string `json:"text"`
	CreatedAt string `json:"createdAt,omitempty"`
}

type ImportSessionWire struct {
	SessionID    string                     `json:"sessionId,omitempty"`
	Title        string                     `json:"title,omitempty"`
	CWD          string                     `json:"cwd,omitempty"`
	UpdatedAt    string                     `json:"updatedAt,omitempty"`
	MessageCount int                        `json:"messageCount"`
	Truncated    bool                       `json:"truncated,omitempty"`
	Messages     []ImportSessionMessageWire `json:"messages"`
}

type ImportItemWire struct {
	ID            string             `json:"id"`
	Source        string             `json:"source"`
	Sources       []string           `json:"sources,omitempty"`
	Name          string             `json:"name"`
	Scope         string             `json:"scope,omitempty"`
	ProjectName   string             `json:"projectName,omitempty"`
	ProjectPath   string             `json:"projectPath,omitempty"`
	Kind          string             `json:"kind"`
	Text          string             `json:"text,omitempty"`
	ArchiveBase64 string             `json:"archiveBase64,omitempty"`
	Files         []string           `json:"files,omitempty"`
	MCP           *ImportMCPWire     `json:"mcp,omitempty"`
	Session       *ImportSessionWire `json:"session,omitempty"`
}

type ImportManifestWire struct {
	SchemaVersion int              `json:"schemaVersion"`
	Items         []ImportItemWire `json:"items"`
	Warnings      []string         `json:"warnings,omitempty"`
}

type MaterialCandidate struct {
	Wire              ImportItemWire
	Preview           string
	ScrubbedKeys      []string
	SizeBytes         int64
	SelectedByDefault bool
}

type MaterialScanBundle struct {
	DiscoveryGranted  bool
	Items             []MaterialCandidate
	Warnings          []string
	TotalScrubbedKeys int
}

type MaterialScanConfig struct {
	UserHome        string
	AuthorizedDirs  []DispatchedDirectory
	Grant           sandbox.DiscoveryGrant
	IncludeSessions bool
	Scrub           func(string) string
}

func ScanLocalMaterials(cfg MaterialScanConfig) (*MaterialScanBundle, error) {
	if !cfg.Grant.AllowsPathScan() {
		return &MaterialScanBundle{DiscoveryGranted: false}, nil
	}
	home := strings.TrimSpace(cfg.UserHome)
	if home == "" {
		return &MaterialScanBundle{DiscoveryGranted: true}, nil
	}
	bundle := &MaterialScanBundle{DiscoveryGranted: true}
	seen := make(map[string]bool)

	scanGlobalInstructions(home, cfg.Scrub, bundle, seen)
	scanGlobalSkills(home, bundle, seen)
	scanGlobalMCPs(home, cfg.Scrub, bundle, seen)
	scanProjectMaterials(home, cfg.AuthorizedDirs, cfg.Scrub, bundle, seen)
	if cfg.IncludeSessions {
		scanSessionMaterials(home, cfg.Grant, cfg.Scrub, bundle, seen)
	}
	if len(bundle.Items) > maxMaterialItems {
		bundle.Items = bundle.Items[:maxMaterialItems]
		bundle.Warnings = append(bundle.Warnings, "material package truncated to 256 items")
	}
	for _, item := range bundle.Items {
		bundle.TotalScrubbedKeys += len(item.ScrubbedKeys)
	}
	return bundle, nil
}

func addCandidate(bundle *MaterialScanBundle, seen map[string]bool, cand MaterialCandidate) {
	if cand.Wire.ID == "" || seen[cand.Wire.ID] {
		return
	}
	seen[cand.Wire.ID] = true
	bundle.Items = append(bundle.Items, cand)
}

func deriveMaterialID(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "|")))
	return hex.EncodeToString(sum[:])
}

func applyScrub(scrub func(string) string, text string) string {
	if scrub == nil {
		return text
	}
	return scrub(text)
}

func previewSnippet(text string) string {
	cleaned := strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	runes := []rune(cleaned)
	if len(runes) <= maxMaterialPreviewRunes {
		return cleaned
	}
	return string(runes[:maxMaterialPreviewRunes-3]) + "..."
}

func scanGlobalInstructions(home string, scrub func(string) string, bundle *MaterialScanBundle, seen map[string]bool) {
	candidates := []struct {
		source string
		name   string
		path   string
	}{
		{source: "claude", name: "CLAUDE.md", path: filepath.Join(home, ".claude", "CLAUDE.md")},
		{source: "codex", name: "AGENTS.md", path: filepath.Join(home, ".codex", "AGENTS.md")},
	}
	for _, c := range candidates {
		raw, err := readBoundedFile(c.path, maxMaterialFileBytes)
		if err != nil {
			continue
		}
		text := strings.TrimSpace(applyScrub(scrub, string(raw)))
		if text == "" {
			continue
		}
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:     deriveMaterialID("instructions", c.source, "global", "", c.name),
				Source: c.source,
				Name:   c.name,
				Scope:  "global",
				Kind:   "instructions",
				Text:   text,
			},
			Preview:           previewSnippet(text),
			SizeBytes:         int64(len(text)),
			SelectedByDefault: true,
		})
	}
}

func scanProjectMaterials(
	userHome string,
	dirs []DispatchedDirectory,
	scrub func(string) string,
	bundle *MaterialScanBundle,
	seen map[string]bool,
) {
	for _, dir := range dirs {
		validRoot, err := sandbox.ValidateConnectorDirectory(dir.Path, userHome)
		if err != nil {
			continue
		}
		projName := strings.TrimSpace(dir.Label)
		if projName == "" {
			projName = filepath.Base(validRoot)
		}
		scanProjectInstructionFiles(validRoot, projName, scrub, bundle, seen)
		scanSkillDirRoot(filepath.Join(validRoot, ".claude", "skills"), "claude", "project", projName, validRoot, bundle, seen)
		scanJSONMCPConfigFile(filepath.Join(validRoot, ".mcp.json"), "claude", "project", projName, validRoot, scrub, bundle, seen)
	}
}

func scanProjectInstructionFiles(
	root string,
	projName string,
	scrub func(string) string,
	bundle *MaterialScanBundle,
	seen map[string]bool,
) {
	files := []struct {
		source string
		name   string
	}{
		{source: "claude", name: "CLAUDE.md"},
		{source: "codex", name: "AGENTS.md"},
	}
	for _, f := range files {
		raw, err := readBoundedFile(filepath.Join(root, f.name), maxMaterialFileBytes)
		if err != nil {
			continue
		}
		text := strings.TrimSpace(applyScrub(scrub, string(raw)))
		if text == "" {
			continue
		}
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:          deriveMaterialID("instructions", f.source, "project", root, f.name),
				Source:      f.source,
				Name:        f.name,
				Scope:       "project",
				ProjectName: projName,
				ProjectPath: root,
				Kind:        "instructions",
				Text:        text,
			},
			Preview:           previewSnippet(text),
			SizeBytes:         int64(len(text)),
			SelectedByDefault: true,
		})
	}
}

func scanGlobalSkills(home string, bundle *MaterialScanBundle, seen map[string]bool) {
	scanSkillDirRoot(filepath.Join(home, ".claude", "skills"), "claude", "global", "", "", bundle, seen)
	scanSkillDirRoot(filepath.Join(home, ".codex", "skills"), "codex", "global", "", "", bundle, seen)
}

func scanSkillDirRoot(
	root string,
	source string,
	scope string,
	projName string,
	projPath string,
	bundle *MaterialScanBundle,
	seen map[string]bool,
) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		skillDir := filepath.Join(root, entry.Name())
		skillMD, err := readBoundedFile(filepath.Join(skillDir, "SKILL.md"), maxMaterialFileBytes)
		if err != nil {
			continue
		}
		archiveB64, files, zipBytes, err := archiveSkillDirBase64(skillDir)
		if err != nil {
			continue
		}
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:            deriveMaterialID("skill", source, scope, projPath, entry.Name()),
				Source:        source,
				Name:          clampName(entry.Name()),
				Scope:         scope,
				ProjectName:   projName,
				ProjectPath:   projPath,
				Kind:          "skill",
				ArchiveBase64: archiveB64,
				Files:         files,
			},
			Preview:           previewSnippet(string(skillMD)),
			SizeBytes:         int64(zipBytes),
			SelectedByDefault: true,
		})
	}
}

func archiveSkillDirBase64(skillDir string) (string, []string, int, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	var files []string
	totalBytes := 0
	err := filepath.WalkDir(skillDir, func(path string, d fs.DirEntry, walkErr error) error {
		return writeSkillZipEntry(skillDir, path, d, walkErr, zw, &files, &totalBytes)
	})
	if closeErr := zw.Close(); err == nil {
		err = closeErr
	}
	if err != nil || len(files) == 0 {
		return "", nil, 0, err
	}
	slices.Sort(files)
	return base64.StdEncoding.EncodeToString(buf.Bytes()), files, buf.Len(), nil
}

func writeSkillZipEntry(
	skillDir, path string,
	d fs.DirEntry,
	walkErr error,
	zw *zip.Writer,
	files *[]string,
	totalBytes *int,
) error {
	if walkErr != nil {
		return walkErr
	}
	if d.IsDir() {
		if strings.HasPrefix(d.Name(), ".") && path != skillDir {
			return filepath.SkipDir
		}
		return nil
	}
	if len(*files) >= maxSkillArchiveFiles {
		return nil
	}
	rel, err := filepath.Rel(skillDir, path)
	if err != nil {
		return err
	}
	raw, err := readBoundedFile(path, maxMaterialFileBytes)
	if err != nil {
		return nil
	}
	*totalBytes += len(raw)
	if *totalBytes > 8<<20 {
		return nil
	}
	relSlash := filepath.ToSlash(rel)
	w, err := zw.Create(relSlash)
	if err != nil {
		return err
	}
	if _, err := w.Write(raw); err != nil {
		return err
	}
	*files = append(*files, relSlash)
	return nil
}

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
	parts := strings.SplitN(rest, ".", 2)
	name := strings.Trim(strings.TrimSpace(parts[0]), `"'`)
	if len(parts) == 1 {
		return name, ""
	}
	return name, strings.TrimSpace(parts[1])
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

func scanSessionMaterials(
	home string,
	grant sandbox.DiscoveryGrant,
	scrub func(string) string,
	bundle *MaterialScanBundle,
	seen map[string]bool,
) {
	cands, err := localenv.PreviewExternalSessions(home, grant, []string{"claude", "codex"}, nil)
	if err != nil {
		return
	}
	for _, c := range cands {
		if c.Source != "claude" && c.Source != "codex" {
			continue
		}
		_, msgs, err := localenv.LoadExternalSessionMessages(home, grant, c.ID, []string{c.Source})
		if err != nil || len(msgs) == 0 {
			continue
		}
		wireSession := buildSessionWire(c, msgs, scrub)
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:          deriveMaterialID("session", c.Source, "global", c.ProjectCWD, c.ID),
				Source:      c.Source,
				Name:        clampName(c.Title),
				Scope:       "global",
				ProjectPath: c.ProjectCWD,
				Kind:        "session",
				Session:     &wireSession,
			},
			Preview:           previewSnippet(applyScrub(scrub, c.Preview)),
			SizeBytes:         int64(len(wireSession.Messages) * 128),
			SelectedByDefault: false,
		})
	}
}

func buildSessionWire(c localenv.ExternalSessionCandidate, msgs []localenv.ImportedSessionMessage, scrub func(string) string) ImportSessionWire {
	truncated := false
	sliceMsgs := msgs
	if len(sliceMsgs) > maxSessionExportMessages {
		sliceMsgs = sliceMsgs[len(sliceMsgs)-maxSessionExportMessages:]
		truncated = true
	}
	out := make([]ImportSessionMessageWire, 0, len(sliceMsgs))
	for _, m := range sliceMsgs {
		role := "user"
		if strings.EqualFold(m.Role, "assistant") {
			role = "assistant"
		}
		text := strings.TrimSpace(applyScrub(scrub, m.Content))
		if text == "" {
			continue
		}
		item := ImportSessionMessageWire{Role: role, Text: text}
		if m.TimestampUnix > 0 {
			item.CreatedAt = time.Unix(m.TimestampUnix, 0).UTC().Format(time.RFC3339)
		}
		out = append(out, item)
	}
	updatedAt := ""
	if c.UpdatedAtUnix > 0 {
		updatedAt = time.Unix(c.UpdatedAtUnix, 0).UTC().Format(time.RFC3339)
	}
	return ImportSessionWire{
		SessionID:    c.ID,
		Title:        c.Title,
		CWD:          c.ProjectCWD,
		UpdatedAt:    updatedAt,
		MessageCount: len(out),
		Truncated:    truncated,
		Messages:     out,
	}
}

func formatMCPPreview(mcp ImportMCPWire) string {
	if mcp.URL != "" {
		return mcp.Transport + " " + mcp.URL
	}
	return mcp.Transport + " " + mcp.Command
}

func clampName(name string) string {
	trimmed := strings.TrimSpace(name)
	if len(trimmed) <= 256 {
		return trimmed
	}
	return trimmed[:256]
}

func sortedMapKeys(m map[string]string) []string {
	if len(m) == 0 {
		return nil
	}
	out := make([]string, 0, len(m))
	for k := range m {
		if t := strings.TrimSpace(k); t != "" {
			out = append(out, t)
		}
	}
	slices.Sort(out)
	return out
}

func uniqueSortedStrings(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	set := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if t := strings.TrimSpace(s); t != "" && !set[t] {
			set[t] = true
			out = append(out, t)
		}
	}
	slices.Sort(out)
	return out
}

func readBoundedFile(path string, maxBytes int64) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() || info.Size() > maxBytes {
		return nil, os.ErrNotExist
	}
	return os.ReadFile(path)
}
