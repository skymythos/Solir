package localbrowser

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// FindBrowserExecutable discovers Chromium-based browsers installed on the host (Chrome / Edge / Brave / Chromium).
func FindBrowserExecutable(goos string, env func(string) string) (string, error) {
	for _, candidate := range browserCandidates(goos, env) {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	for _, bin := range []string{"google-chrome", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"} {
		if p, err := exec.LookPath(bin); err == nil {
			return p, nil
		}
	}
	return "", errors.New("no Chromium browser (Chrome, Edge, or Brave) was found on this machine; install Google Chrome or Microsoft Edge")
}

func browserCandidates(goos string, env func(string) string) []string {
	switch goos {
	case "darwin":
		return []string{
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
			"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
			"/Applications/Chromium.app/Contents/MacOS/Chromium",
		}
	case "windows":
		var out []string
		for _, root := range []string{safeEnv(env, "ProgramFiles"), safeEnv(env, "ProgramFiles(x86)"), safeEnv(env, "LOCALAPPDATA")} {
			if root == "" {
				continue
			}
			out = append(out,
				filepath.Join(root, "Google", "Chrome", "Application", "chrome.exe"),
				filepath.Join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
				filepath.Join(root, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
			)
		}
		return out
	default:
		return []string{
			"/usr/bin/google-chrome-stable",
			"/usr/bin/google-chrome",
			"/usr/bin/chromium",
			"/usr/bin/chromium-browser",
			"/usr/bin/microsoft-edge",
			"/usr/bin/brave-browser",
		}
	}
}

// DefaultBrowserUserDataDir returns the user's daily Chrome User Data directory for attach mode.
func DefaultBrowserUserDataDir(goos, homeDir string, env func(string) string) string {
	switch goos {
	case "darwin":
		return filepath.Join(homeDir, "Library", "Application Support", "Google", "Chrome")
	case "windows":
		if localApp := safeEnv(env, "LOCALAPPDATA"); localApp != "" {
			return filepath.Join(localApp, "Google", "Chrome", "User Data")
		}
		return filepath.Join(homeDir, "AppData", "Local", "Google", "Chrome", "User Data")
	default:
		return filepath.Join(homeDir, ".config", "google-chrome")
	}
}

// ReadDevToolsActivePort parses DevToolsActivePort inside userDataDir and builds the local CDP ws:// endpoint.
func ReadDevToolsActivePort(userDataDir string) (string, error) {
	portFile := filepath.Clean(filepath.Join(userDataDir, "DevToolsActivePort"))
	raw, err := os.ReadFile(portFile)
	if err != nil {
		return "", err
	}
	lines := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n")
	if len(lines) < 2 {
		return "", errors.New("invalid DevToolsActivePort file")
	}
	port := strings.TrimSpace(lines[0])
	wsPath := strings.TrimSpace(lines[1])
	if port == "" || !strings.HasPrefix(wsPath, "/") {
		return "", errors.New("invalid DevToolsActivePort endpoint")
	}
	u := url.URL{
		Scheme: "ws",
		Host:   fmt.Sprintf("127.0.0.1:%s", port),
		Path:   wsPath,
	}
	return u.String(), nil
}

func safeEnv(env func(string) string, key string) string {
	if env == nil {
		return ""
	}
	return strings.TrimSpace(env(key))
}
