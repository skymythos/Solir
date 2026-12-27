package connector

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const maxMaterialNameBytes = 256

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
	scanInstructionFiles(home, ImportItemWire{Scope: "global"}, scrub, bundle, seen)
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
		scanInstructionFiles(validRoot, ImportItemWire{Scope: "project", ProjectName: projName, ProjectPath: validRoot}, scrub, bundle, seen)
		scanSkillDirRoot(filepath.Join(validRoot, ".claude", "skills"), "claude", "project", projName, validRoot, bundle, seen)
		scanJSONMCPConfigFile(filepath.Join(validRoot, ".mcp.json"), "claude", "project", projName, validRoot, scrub, bundle, seen)
	}
}

func scanInstructionFiles(
	root string,
	scope ImportItemWire,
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
		dir := root
		if scope.Scope == "global" {
			dir = filepath.Join(root, "."+f.source)
		}
		raw, err := readBoundedFile(filepath.Join(dir, f.name), maxMaterialFileBytes)
		if err != nil {
			continue
		}
		text := strings.TrimSpace(applyScrub(scrub, string(raw)))
		if text == "" {
			continue
		}
		addCandidate(bundle, seen, MaterialCandidate{
			Wire: ImportItemWire{
				ID:          deriveMaterialID("instructions", f.source, scope.Scope, scope.ProjectPath, f.name),
				Source:      f.source,
				Name:        f.name,
				Scope:       scope.Scope,
				ProjectName: scope.ProjectName,
				ProjectPath: scope.ProjectPath,
				Kind:        "instructions",
				Text:        text,
			},
			Preview:           previewSnippet(text),
			SizeBytes:         int64(len(text)),
			SelectedByDefault: true,
		})
	}
}

func clampName(name string) string {
	trimmed := strings.TrimSpace(name)
	if len(trimmed) <= maxMaterialNameBytes {
		return trimmed
	}
	return trimmed[:maxMaterialNameBytes]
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
