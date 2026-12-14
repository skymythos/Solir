package tools

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const versionProbeTimeout = 2 * time.Second

var (
	semverExtractRE = regexp.MustCompile(`\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z._-]+)?)\b`)
	plistVersionRE  = regexp.MustCompile(`(?s)<key>CFBundleShortVersionString</key>\s*<string>([^<]+)</string>`)

	versionCacheMu sync.RWMutex
	versionCache   = make(map[versionCacheKey]string)
)

type versionCacheKey struct {
	path        string
	modTimeNano int64
	size        int64
}

func probeBinaryVersion(path string, args []string) string {
	clean := filepath.Clean(strings.TrimSpace(path))
	if clean == "" {
		return ""
	}
	resolved := clean
	if target, err := filepath.EvalSymlinks(clean); err == nil && target != "" {
		resolved = target
	}
	info, err := os.Stat(resolved)
	if err != nil || info.IsDir() {
		return ""
	}
	key := versionCacheKey{
		path:        resolved,
		modTimeNano: info.ModTime().UnixNano(),
		size:        info.Size(),
	}
	versionCacheMu.RLock()
	cached, ok := versionCache[key]
	versionCacheMu.RUnlock()
	if ok {
		return cached
	}

	probeArgs := args
	if len(probeArgs) == 0 {
		probeArgs = []string{"--version"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), versionProbeTimeout)
	defer cancel()
	out, cmdErr := exec.CommandContext(ctx, clean, probeArgs...).CombinedOutput()
	ver := ""
	if cmdErr == nil || len(out) > 0 {
		ver = extractSemverString(string(out))
	}

	if ver != "" || ctx.Err() == nil {
		versionCacheMu.Lock()
		versionCache[key] = ver
		versionCacheMu.Unlock()
	}
	return ver
}

func invalidateVersionProbeCache() {
	versionCacheMu.Lock()
	clear(versionCache)
	versionCacheMu.Unlock()
}

func extractSemverString(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if match := semverExtractRE.FindStringSubmatch(trimmed); len(match) >= 2 {
		return match[1]
	}
	return ""
}

func readPlistBundleVersion(appPath string) string {
	plistPath := filepath.Join(appPath, "Contents", "Info.plist")
	raw, err := os.ReadFile(plistPath)
	if err != nil {
		return ""
	}
	if !bytes.HasPrefix(raw, []byte("bplist")) {
		if match := plistVersionRE.FindSubmatch(raw); len(match) >= 2 {
			return strings.TrimSpace(string(match[1]))
		}
		return ""
	}
	if runtime.GOOS != "darwin" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), versionProbeTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/libexec/PlistBuddy", "-c", "Print :CFBundleShortVersionString", plistPath).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func compareSemver(a, b string) int {
	pa, okA := parseSemverParts(a)
	pb, okB := parseSemverParts(b)
	if okA != okB {
		if okA {
			return 1
		}
		return -1
	}
	if !okA {
		return strings.Compare(a, b)
	}
	for i := range 3 {
		if pa[i] != pb[i] {
			if pa[i] > pb[i] {
				return 1
			}
			return -1
		}
	}
	return 0
}

func parseSemverParts(raw string) ([3]int, bool) {
	clean := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	if idx := strings.IndexAny(clean, "-+"); idx >= 0 {
		clean = clean[:idx]
	}
	segs := strings.Split(clean, ".")
	if len(segs) < 2 {
		return [3]int{}, false
	}
	var out [3]int
	for i := 0; i < len(segs) && i < 3; i++ {
		val, err := strconv.Atoi(segs[i])
		if err != nil || val < 0 {
			return [3]int{}, false
		}
		out[i] = val
	}
	return out, true
}

func hasHostKeychainItem(homeDir, service, account string) bool {
	if runtime.GOOS != "darwin" || strings.TrimSpace(homeDir) == "" {
		return false
	}
	kcPath := resolveKeychainDBPath(homeDir)
	if kcPath == "" {
		return false
	}
	args := []string{"find-generic-password", "-s", service}
	if account != "" {
		args = append(args, "-a", account)
	}
	args = append(args, kcPath)
	ctx, cancel := context.WithTimeout(context.Background(), versionProbeTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/security", args...)
	return cmd.Run() == nil
}

func resolveKeychainDBPath(homeDir string) string {
	for _, name := range []string{"login.keychain-db", "login.keychain"} {
		cand := filepath.Join(homeDir, "Library", "Keychains", name)
		if info, err := os.Stat(cand); err == nil && !info.IsDir() {
			return cand
		}
	}
	return ""
}
