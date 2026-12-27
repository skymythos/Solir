package localenv

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	skillRuleLimit = 3
	skillCodeRunes = 2
)

type LocalSkill struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Short          string   `json:"short"`
	Dirs           []string `json:"dirs"`
	Source         string   `json:"source"`
	Installed      bool     `json:"installed"`
	Enabled        bool     `json:"enabled"`
	CLISync        []string `json:"cliSync"`
	Trigger        string   `json:"trigger"`
	Rules          []string `json:"rules"`
	BoundEmployees []string `json:"boundEmployees"`
	Desc           string   `json:"desc"`
}

type ExplicitSkillMount struct {
	Name        string
	DirPath     string
	Description string
	Body        string
}

const maxMountedSkillBytes = 16 * 1024

func ResolveExplicitSkills(homeDir string, names []string) []ExplicitSkillMount {
	cleanHome := strings.TrimSpace(homeDir)
	if cleanHome == "" || len(names) == 0 {
		return nil
	}
	want := make(map[string]string, len(names))
	for _, raw := range names {
		trimmed := strings.TrimSpace(raw)
		if trimmed != "" {
			want[strings.ToLower(trimmed)] = trimmed
		}
	}
	if len(want) == 0 {
		return nil
	}
	roots := skillSearchRoots(cleanHome)
	found := make(map[string]ExplicitSkillMount, len(want))
	for _, root := range roots {
		collectExplicitSkillsFromRoot(root, want, found)
	}
	out := make([]ExplicitSkillMount, 0, len(found))
	for _, name := range names {
		if mount, ok := found[strings.ToLower(strings.TrimSpace(name))]; ok {
			out = append(out, mount)
			delete(found, strings.ToLower(strings.TrimSpace(name)))
		}
	}
	return out
}

func skillSearchRoots(cleanHome string) []string {
	roots := []string{
		filepath.Join(cleanHome, ".agents", "skills"),
		filepath.Join(cleanHome, ".claude", "skills"),
		filepath.Join(cleanHome, ".gemini", "config", "skills"),
	}
	pluginsDir := filepath.Join(cleanHome, ".gemini", "config", "plugins")
	entries, err := os.ReadDir(pluginsDir)
	if err != nil {
		return roots
	}
	for _, entry := range entries {
		if entry.IsDir() && !strings.HasPrefix(entry.Name(), ".") {
			roots = append(roots, filepath.Join(pluginsDir, entry.Name(), "skills"))
		}
	}
	return roots
}

func collectExplicitSkillsFromRoot(root string, want map[string]string, found map[string]ExplicitSkillMount) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dirPath := filepath.Join(root, entry.Name())
		raw, err := os.ReadFile(filepath.Join(dirPath, "SKILL.md"))
		if err != nil {
			continue
		}
		name, desc := parseSkillFrontmatter(entry.Name(), string(raw))
		key := strings.ToLower(strings.TrimSpace(name))
		if _, wanted := want[key]; !wanted {
			altKey := strings.ToLower(strings.TrimSpace(entry.Name()))
			if _, altWanted := want[altKey]; !altWanted {
				continue
			}
			key = altKey
		}
		if _, exists := found[key]; exists {
			continue
		}
		body := strings.TrimSpace(string(raw))
		if len(body) > maxMountedSkillBytes {
			body = body[:maxMountedSkillBytes]
		}
		found[key] = ExplicitSkillMount{
			Name:        name,
			DirPath:     dirPath,
			Description: desc,
			Body:        body,
		}
	}
}

func ScanSkills(homeDir string, grant sandbox.DiscoveryGrant) []LocalSkill {
	cleanHome := strings.TrimSpace(homeDir)
	if !grant.AllowsPathScan() || cleanHome == "" {
		return nil
	}
	roots := []struct {
		rel string
		abs string
	}{
		{rel: ".agents/skills", abs: filepath.Join(cleanHome, ".agents", "skills")},
		{rel: ".claude/skills", abs: filepath.Join(cleanHome, ".claude", "skills")},
		{rel: ".gemini/config/skills", abs: filepath.Join(cleanHome, ".gemini", "config", "skills")},
	}

	byName := map[string]*LocalSkill{}
	for _, root := range roots {
		scanSkillsRoot(root.rel, root.abs, byName)
	}
	scanAntigravityPluginSkills(cleanHome, byName)

	out := make([]LocalSkill, 0, len(byName))
	for _, item := range byName {
		assignSkillSource(item)
		out = append(out, *item)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func scanSkillsRoot(rel, abs string, byName map[string]*LocalSkill) {
	entries, err := os.ReadDir(abs)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(abs, entry.Name(), "SKILL.md"))
		if err != nil {
			continue
		}
		name, desc := parseSkillFrontmatter(entry.Name(), string(raw))
		item, exists := byName[name]
		if !exists {
			item = &LocalSkill{
				ID:             "sk-" + sanitizeID(name),
				Name:           name,
				Short:          shortCode(name),
				Dirs:           []string{},
				Installed:      true,
				Enabled:        true,
				CLISync:        []string{},
				Trigger:        "Loaded automatically by local CLI when task matches SKILL.md",
				Rules:          extractSkillRules(string(raw), rel),
				BoundEmployees: []string{},
				Desc:           desc,
			}
			byName[name] = item
		}
		if !slices.Contains(item.Dirs, rel) {
			item.Dirs = append(item.Dirs, rel)
		}
	}
}

func scanAntigravityPluginSkills(homeDir string, byName map[string]*LocalSkill) {
	pluginsDir := filepath.Join(homeDir, ".gemini", "config", "plugins")
	entries, err := os.ReadDir(pluginsDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		rel := filepath.Join(".gemini/config/plugins", entry.Name(), "skills")
		abs := filepath.Join(pluginsDir, entry.Name(), "skills")
		scanSkillsRoot(rel, abs, byName)
	}
}

func assignSkillSource(item *LocalSkill) {
	hasClaude := slices.Contains(item.Dirs, ".claude/skills")
	hasAgents := slices.Contains(item.Dirs, ".agents/skills")
	hasAntigravity := hasAntigravitySkillDir(item.Dirs)
	switch {
	case hasAgents && hasClaude && hasAntigravity:
		item.Source = "~/.agents/skills + ~/.claude/skills + ~/.gemini/config"
		item.CLISync = []string{"claude", "codex", "agy", "qwen"}
	case hasClaude && hasAgents:
		item.Source = "~/.agents/skills + ~/.claude/skills"
		item.CLISync = []string{"claude", "codex", "agy", "qwen"}
	case hasAntigravity && !hasAgents && !hasClaude:
		item.Source = "~/.gemini/config/skills/" + item.Name
		item.CLISync = []string{"agy", "gemini"}
	case hasClaude:
		item.Source = "~/.claude/skills/" + item.Name
		item.CLISync = []string{"claude"}
	default:
		item.Source = "~/.agents/skills/" + item.Name
		item.CLISync = []string{"claude", "codex", "agy", "qwen"}
	}
}

func hasAntigravitySkillDir(dirs []string) bool {
	for _, d := range dirs {
		if strings.HasPrefix(d, ".gemini/config/") {
			return true
		}
	}
	return false
}

func parseSkillFrontmatter(fallbackName, raw string) (string, string) {
	name := fallbackName
	desc := "Discovered from local skill directory following SKILL.md"
	lines := strings.Split(raw, "\n")
	if len(lines) == 0 || strings.TrimSpace(lines[0]) != "---" {
		return name, desc
	}
	for _, line := range lines[1:] {
		trimmed := strings.TrimSpace(line)
		if trimmed == "---" {
			break
		}
		if v, ok := trimFrontmatterValue(trimmed, "name:"); ok {
			name = v
		} else if v, ok := trimFrontmatterValue(trimmed, "description:"); ok {
			desc = v
		}
	}
	return name, desc
}

func trimFrontmatterValue(line, prefix string) (string, bool) {
	if !strings.HasPrefix(line, prefix) {
		return "", false
	}
	v := strings.Trim(strings.TrimSpace(strings.TrimPrefix(line, prefix)), `"'`)
	return v, v != ""
}

func extractSkillRules(raw, dir string) []string {
	var rules []string
	for line := range strings.SplitSeq(raw, "\n") {
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "- ") || strings.HasPrefix(t, "* ") {
			item := strings.TrimSpace(t[2:])
			if item != "" {
				rules = append(rules, item)
			}
			if len(rules) >= skillRuleLimit {
				break
			}
		}
	}
	if len(rules) == 0 {
		rules = append(rules, fmt.Sprintf("Loaded from ~/%s SKILL.md", dir))
	}
	return rules
}

func sanitizeID(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	return strings.Trim(b.String(), "-")
}

func shortCode(name string) string {
	upper := strings.ToUpper(strings.ReplaceAll(name, "-", ""))
	runes := []rune(upper)
	if len(runes) >= skillCodeRunes {
		return string(runes[:skillCodeRunes])
	}
	if len(runes) == 1 {
		return string(runes)
	}
	return "SK"
}
