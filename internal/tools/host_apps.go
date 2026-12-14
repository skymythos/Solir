package tools

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type HostAppEntry struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Category  string `json:"category"`
	AppPath   string `json:"appPath"`
	Installed bool   `json:"installed"`
}

type hostAppSpec struct {
	id                string
	name              string
	category          string
	bundleName        string
	cliBin            string
	alwaysOnDarwin    bool
	darwinDefaultPath string
}

var defaultHostAppCatalog = []hostAppSpec{
	{id: "cursor", name: "Cursor", category: "editor", bundleName: "Cursor.app", cliBin: "cursor"},
	{id: "vscode", name: "VS Code", category: "editor", bundleName: "Visual Studio Code.app", cliBin: "code"},
	{id: "zed", name: "Zed", category: "editor", bundleName: "Zed.app", cliBin: "zed"},
	{id: "windsurf", name: "Windsurf", category: "editor", bundleName: "Windsurf.app", cliBin: "windsurf"},
	{id: "antigravity", name: "Antigravity", category: "editor", bundleName: "Antigravity.app", cliBin: "antigravity"},
	{id: "xcode", name: "Xcode", category: "editor", bundleName: "Xcode.app", cliBin: "xed"},
	{id: "ghostty", name: "Ghostty", category: "terminal", bundleName: "Ghostty.app", cliBin: "ghostty"},
	{id: "iterm2", name: "iTerm2", category: "terminal", bundleName: "iTerm.app"},
	{id: "warp", name: "Warp", category: "terminal", bundleName: "Warp.app", cliBin: "warp"},
	{id: "terminal", name: "Terminal", category: "terminal", bundleName: "Terminal.app"},
	{
		id:                "finder",
		name:              "Finder",
		category:          "files",
		bundleName:        "Finder.app",
		alwaysOnDarwin:    true,
		darwinDefaultPath: "/System/Library/CoreServices/Finder.app",
	},
}

func DefaultHostAppDirs(userHome string) []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	home := strings.TrimSpace(userHome)
	if home == "" {
		if resolved, err := os.UserHomeDir(); err == nil {
			home = strings.TrimSpace(resolved)
		}
	}
	dirs := []string{"/Applications"}
	if home != "" {
		dirs = append(dirs, filepath.Join(home, "Applications"))
	}
	dirs = append(dirs, "/System/Applications", "/System/Applications/Utilities")
	return normalizeHostAppDirs(dirs)
}

func (m *Manager) HostAppSearchDirs() []string {
	var dirs []string
	sysDir := strings.TrimSpace(m.systemAppsDir)
	if sysDir != "" {
		dirs = append(dirs, sysDir)
	}
	if strings.TrimSpace(m.userHome) != "" {
		dirs = append(dirs, filepath.Join(m.userHome, "Applications"))
	}
	if runtime.GOOS == "darwin" && sysDir == "/Applications" {
		dirs = append(dirs, "/System/Applications", "/System/Applications/Utilities")
	}
	return normalizeHostAppDirs(dirs)
}

func DetectHostApps(grant sandbox.DiscoveryGrant, appDirs []string) ([]HostAppEntry, bool) {
	if !grant.AllowsPathScan() {
		return nil, false
	}
	searchAppDirs := normalizeHostAppDirs(appDirs)
	if len(appDirs) == 0 {
		searchAppDirs = DefaultHostAppDirs("")
	}
	pathDirs := normalizeHostAppDirs(filepath.SplitList(os.Getenv("PATH")))
	detected := make([]HostAppEntry, 0, len(defaultHostAppCatalog))
	for _, spec := range defaultHostAppCatalog {
		entry, ok := detectSingleHostApp(spec, searchAppDirs, pathDirs)
		if !ok {
			continue
		}
		detected = append(detected, entry)
	}
	return detected, true
}

func detectSingleHostApp(spec hostAppSpec, appDirs, pathDirs []string) (HostAppEntry, bool) {
	if bundlePath := findAppBundleInDirs(spec.bundleName, appDirs); bundlePath != "" {
		return HostAppEntry{
			ID:        spec.id,
			Name:      spec.name,
			Category:  spec.category,
			AppPath:   bundlePath,
			Installed: true,
		}, true
	}
	if spec.cliBin != "" {
		if binPath := findBinaryInDirs(spec.cliBin, pathDirs); binPath != "" {
			return HostAppEntry{
				ID:        spec.id,
				Name:      spec.name,
				Category:  spec.category,
				AppPath:   binPath,
				Installed: true,
			}, true
		}
	}
	if spec.alwaysOnDarwin && runtime.GOOS == "darwin" {
		return HostAppEntry{
			ID:        spec.id,
			Name:      spec.name,
			Category:  spec.category,
			AppPath:   spec.darwinDefaultPath,
			Installed: true,
		}, true
	}
	return HostAppEntry{}, false
}

func findAppBundleInDirs(bundleName string, appDirs []string) string {
	if strings.TrimSpace(bundleName) == "" {
		return ""
	}
	for _, dir := range appDirs {
		cand := filepath.Join(dir, bundleName)
		info, err := os.Stat(cand)
		if err == nil && info.IsDir() {
			return cand
		}
	}
	return ""
}

func normalizeHostAppDirs(dirs []string) []string {
	seen := make(map[string]struct{}, len(dirs))
	out := make([]string, 0, len(dirs))
	for _, raw := range dirs {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		clean := filepath.Clean(trimmed)
		if clean == "." {
			continue
		}
		if _, exists := seen[clean]; exists {
			continue
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	return out
}
