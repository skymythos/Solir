package localenv

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

type discoveredSessionFile struct {
	id         string
	source     string
	path       string
	modTimeSec int64
}

func discoverExternalSessionFiles(realHome string, sources []string) []discoveredSessionFile {
	seen := make(map[string]bool)
	var out []discoveredSessionFile
	for _, src := range sources {
		var discovered []discoveredSessionFile
		switch src {
		case configSourceClaude:
			discovered = discoverClaudeSessionFiles(realHome)
		case configSourceCodex:
			discovered = discoverCodexSessionFiles(realHome)
		case configSourceAntigravity:
			discovered = discoverAntigravitySessionFiles(realHome)
		}
		for _, item := range discovered {
			if seen[item.id] {
				continue
			}
			seen[item.id] = true
			out = append(out, item)
		}
	}
	return out
}

func discoverClaudeSessionFiles(realHome string) []discoveredSessionFile {
	root, ok := resolveContainedDir(realHome, filepath.Join(realHome, ".claude", "projects"))
	if !ok {
		return nil
	}
	projects, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var out []discoveredSessionFile
	for _, proj := range projects {
		projDir, dirOK := resolveContainedDir(realHome, filepath.Join(root, proj.Name()))
		if !dirOK {
			continue
		}
		out = append(out, collectMatchingFilesInDir(realHome, configSourceClaude, projDir, "", ".jsonl")...)
	}
	return out
}

func discoverCodexSessionFiles(realHome string) []discoveredSessionFile {
	roots := []string{
		filepath.Join(realHome, ".codex", "sessions"),
		filepath.Join(realHome, ".codex", "archived_sessions"),
	}
	var out []discoveredSessionFile
	for _, candidateRoot := range roots {
		resolvedRoot, ok := resolveContainedDir(realHome, candidateRoot)
		if !ok {
			continue
		}
		out = append(out, walkCodexRolloutFiles(realHome, resolvedRoot)...)
	}
	return out
}

func walkCodexRolloutFiles(realHome, resolvedRoot string) []discoveredSessionFile {
	var out []discoveredSessionFile
	walkErr := filepath.WalkDir(resolvedRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if !isPathContainedIn(realHome, filepath.Clean(path)) {
				return filepath.SkipDir
			}
			return nil
		}
		name := d.Name()
		if !strings.HasPrefix(name, "rollout-") || !strings.HasSuffix(name, ".jsonl") {
			return nil
		}
		if item, ok := buildDiscoveredSessionFile(realHome, configSourceCodex, path); ok {
			out = append(out, item)
		}
		return nil
	})
	if walkErr != nil {
		return out
	}
	return out
}

func discoverAntigravitySessionFiles(realHome string) []discoveredSessionFile {
	out := discoverGeminiTmpSessionFiles(realHome)
	cliSessionsDir := filepath.Join(realHome, ".gemini", "antigravity-cli", "sessions")
	if resolvedDir, ok := resolveContainedDir(realHome, cliSessionsDir); ok {
		out = append(out, collectMatchingFilesInDir(realHome, configSourceAntigravity, resolvedDir, "", ".json")...)
	}
	return out
}

func discoverGeminiTmpSessionFiles(realHome string) []discoveredSessionFile {
	tmpRoot, ok := resolveContainedDir(realHome, filepath.Join(realHome, ".gemini", "tmp"))
	if !ok {
		return nil
	}
	entries, err := os.ReadDir(tmpRoot)
	if err != nil {
		return nil
	}
	var out []discoveredSessionFile
	for _, entry := range entries {
		chatsDir, chatsOK := resolveContainedDir(realHome, filepath.Join(tmpRoot, entry.Name(), "chats"))
		if !chatsOK {
			continue
		}
		out = append(out, collectMatchingFilesInDir(realHome, configSourceAntigravity, chatsDir, "session-", ".json")...)
	}
	return out
}

func collectMatchingFilesInDir(realHome, source, dirPath, prefix, suffix string) []discoveredSessionFile {
	entries, err := os.ReadDir(dirPath)
	if err != nil {
		return nil
	}
	var out []discoveredSessionFile
	for _, entry := range entries {
		name := entry.Name()
		if prefix != "" && !strings.HasPrefix(name, prefix) {
			continue
		}
		if suffix != "" && !strings.HasSuffix(name, suffix) {
			continue
		}
		item, ok := buildDiscoveredSessionFile(realHome, source, filepath.Join(dirPath, name))
		if !ok {
			continue
		}
		out = append(out, item)
	}
	return out
}

func buildDiscoveredSessionFile(realHome, source, path string) (discoveredSessionFile, bool) {
	resolvedPath, info, ok := resolveContainedRegularFile(realHome, path)
	if !ok {
		return discoveredSessionFile{}, false
	}
	rel, err := filepath.Rel(realHome, resolvedPath)
	if err != nil {
		return discoveredSessionFile{}, false
	}
	return discoveredSessionFile{
		id:         buildExternalSessionID(source, filepath.ToSlash(rel)),
		source:     source,
		path:       resolvedPath,
		modTimeSec: max(info.ModTime().Unix(), 0),
	}, true
}

func buildExternalSessionID(source, relSlash string) string {
	sum := sha256.Sum256([]byte(source + "\x00" + relSlash))
	return fmt.Sprintf("extsess:%s:%s", source, hex.EncodeToString(sum[:12]))
}

func resolveContainedDir(realHome, path string) (string, bool) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", false
	}
	clean := filepath.Clean(resolved)
	if !isPathContainedIn(realHome, clean) {
		return "", false
	}
	info, err := os.Stat(clean)
	if err != nil || !info.IsDir() {
		return "", false
	}
	return clean, true
}

func resolveContainedRegularFile(realHome, path string) (string, os.FileInfo, bool) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", nil, false
	}
	clean := filepath.Clean(resolved)
	if !isPathContainedIn(realHome, clean) {
		return "", nil, false
	}
	info, err := os.Stat(clean)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxSessionImportFileBytes {
		return "", nil, false
	}
	return clean, info, true
}

func isPathContainedIn(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	return !filepath.IsAbs(rel)
}

func readBoundedContainedSessionFile(realHome, path string) ([]byte, bool) {
	resolvedPath, _, ok := resolveContainedRegularFile(realHome, path)
	if !ok {
		return nil, false
	}
	f, err := os.Open(resolvedPath)
	if err != nil {
		return nil, false
	}
	defer func() {
		_ = f.Close()
	}()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxSessionImportFileBytes {
		return nil, false
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxSessionImportFileBytes+1))
	if err != nil || len(raw) > maxSessionImportFileBytes {
		return nil, false
	}
	return raw, true
}
