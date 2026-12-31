package agentio

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func ProtectedPath(path, home string) bool {
	return path != "" && path != "." && sandbox.ValidateGrantPath(path, home) != nil
}

func WorkspaceFile(dir, home, path string) bool {
	if !filepath.IsAbs(dir) || !singlePath(path) {
		return false
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(dir, path)
	}
	rel, err := filepath.Rel(dir, path)
	if err != nil || !filepath.IsLocal(rel) || rel == "." || ProtectedPath(path, home) {
		return false
	}
	if !visibleFile(rel) {
		return false
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	allowed := regularWorkspacePath(root, rel)
	return root.Close() == nil && allowed
}

func singlePath(path string) bool {
	if path == "" || strings.ContainsAny(path, ",\n\r\x00") {
		return false
	}
	for segment := range strings.SplitSeq(filepath.ToSlash(path), "/") {
		if segment == ".." {
			return false
		}
	}
	return true
}

func regularWorkspacePath(root *os.Root, rel string) bool {
	for parent := filepath.Dir(rel); parent != "."; parent = filepath.Dir(parent) {
		info, err := root.Lstat(parent)
		if err != nil || !info.IsDir() {
			return false
		}
	}
	info, err := root.Lstat(rel)
	if os.IsNotExist(err) {
		return true
	}
	return err == nil && info.Mode().IsRegular()
}

func visibleFile(rel string) bool {
	for segment := range strings.SplitSeq(rel, string(filepath.Separator)) {
		if strings.HasPrefix(segment, ".") || strings.EqualFold(segment, "solir.yaml") {
			return false
		}
	}
	return true
}
