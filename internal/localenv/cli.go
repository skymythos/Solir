package localenv

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
)

var knownCLICommands = map[string]string{
	"claude":   "claude",
	"codex":    "codex",
	"agy":      "agy",
	"gemini":   "gemini",
	"opencode": "opencode",
	"pi":       "pi",
	"qwen":     "qwen",
	"grok":     "grok",
}

func ResolveCLIPath(homeDir, id string) string {
	cmdName, ok := knownCLICommands[strings.ToLower(strings.TrimSpace(id))]
	if !ok {
		return ""
	}
	searchDirs := filepath.SplitList(os.Getenv("PATH"))
	searchDirs = append(searchDirs,
		"/opt/homebrew/bin",
		"/usr/local/bin",
		filepath.Join(homeDir, ".local", "bin"),
		filepath.Join(homeDir, ".claude", "local"),
		filepath.Join(homeDir, ".npm-global", "bin"),
		filepath.Join(homeDir, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin"),
		filepath.Join(homeDir, "Applications", "Codex.app", "Contents", "Resources"),
		filepath.Join(homeDir, "Applications", "Codex.app", "Contents", "Resources", "codex-cli", "bin"),
		filepath.Join(homeDir, "Applications", "Claude.app", "Contents", "Resources"),
		filepath.Join(homeDir, "Applications", "Gemini.app", "Contents", "Helpers"),
		"/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin",
		"/Applications/Codex.app/Contents/Resources",
		"/Applications/Codex.app/Contents/Resources/codex-cli/bin",
		"/Applications/Claude.app/Contents/Resources",
		"/Applications/Gemini.app/Contents/Helpers",
	)
	for _, dir := range searchDirs {
		if dir == "" {
			continue
		}
		cand := filepath.Join(dir, cmdName)
		if isExecutable(cand) {
			return cand
		}
	}
	if cmdName == "claude" && homeDir != "" {
		if found := findLatestVersionedCLI(filepath.Join(homeDir, ".local", "share", "claude", "versions"), ""); found != "" {
			return found
		}
		if found := findLatestVersionedCLI(filepath.Join(homeDir, "Library", "Application Support", "Claude", "claude-code"), "claude"); found != "" {
			return found
		}
	}
	return ""
}

func findLatestVersionedCLI(rootDir, childName string) string {
	entries, err := os.ReadDir(rootDir)
	if err != nil {
		return ""
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), ".") {
			names = append(names, entry.Name())
		}
	}
	slices.Sort(names)
	for _, name := range slices.Backward(names) {
		cand := filepath.Join(rootDir, name)
		if childName != "" {
			cand = filepath.Join(cand, childName)
		}
		if isExecutable(cand) {
			return cand
		}
	}
	return ""
}

func isExecutable(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	return info.Mode()&0o111 != 0
}
