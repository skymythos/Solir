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

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	versionMatchFields   = 2
	versionComponents    = 3
	minVersionComponents = 2
)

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

func probeBinaryVersion(path string, args []string, extraPathDirs []string) string {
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
	ctx, cancel := versionProbeBudget.bind(context.Background())
	defer cancel()
	cmd := exec.CommandContext(ctx, clean, probeArgs...)
	cmd.Env = buildVersionProbeEnv(clean, extraPathDirs)
	out, cmdErr := cmd.CombinedOutput()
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

func buildVersionProbeEnv(cleanBin string, extraPathDirs []string) []string {
	front := append(sandbox.BinaryCompanionBinDirs(cleanBin), extraPathDirs...)
	front = append(front, sandbox.HostSystemToolchainBinDirs()...)
	front = append(front, "/usr/bin", "/bin")
	mergedPath := sandbox.BuildCommandPath(front, os.Getenv("PATH"), "", false)
	return replaceEnvVar(os.Environ(), "PATH", mergedPath)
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
	if match := semverExtractRE.FindStringSubmatch(trimmed); len(match) >= versionMatchFields {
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
		if match := plistVersionRE.FindSubmatch(raw); len(match) >= versionMatchFields {
			return strings.TrimSpace(string(match[1]))
		}
		return ""
	}
	if runtime.GOOS != "darwin" {
		return ""
	}
	ctx, cancel := versionProbeBudget.bind(context.Background())
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/libexec/PlistBuddy", "-c", "Print :CFBundleShortVersionString", plistPath).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func (t ToolEntry) SupportsRelease(minimum string, firstAlpha int) bool {
	if order := compareSemver(t.Version, minimum); order != 0 {
		return order > 0
	}
	version, _, _ := strings.Cut(t.Version, "+")
	_, pre, preview := strings.Cut(version, "-")
	if !preview {
		return true
	}
	alpha, ok := strings.CutPrefix(pre, "alpha.")
	if !ok || firstAlpha < 1 {
		return false
	}
	build, _, _ := strings.Cut(alpha, ".")
	n, err := strconv.Atoi(build)
	return err == nil && n >= firstAlpha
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
	for i := range versionComponents {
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
	if len(segs) < minVersionComponents {
		return [3]int{}, false
	}
	var out [3]int
	for i := 0; i < len(segs) && i < versionComponents; i++ {
		val, err := strconv.Atoi(segs[i])
		if err != nil || val < 0 {
			return [3]int{}, false
		}
		out[i] = val
	}
	return out, true
}
