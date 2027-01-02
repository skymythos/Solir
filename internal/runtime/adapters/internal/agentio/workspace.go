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

func readOnlySourceRel(dir, home, path string, allowRel func(string) bool) (string, bool) {
	if !filepath.IsAbs(dir) || !singlePath(path) || !filepath.IsAbs(path) || ProtectedPath(path, home) {
		return "", false
	}
	rel, err := filepath.Rel(dir, path)
	if err != nil {
		return "", false
	}
	if rel != "." && (!filepath.IsLocal(rel) || (allowRel != nil && !allowRel(rel))) {
		return "", false
	}
	return rel, true
}

func ReadOnlySourceFile(dir, home, path string, allowRel func(string) bool) bool {
	rel, ok := readOnlySourceRel(dir, home, path, allowRel)
	if !ok {
		return false
	}
	abs := filepath.Join(dir, rel)
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil || resolved != abs {
		return false
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	info, statErr := root.Lstat(rel)
	allowed := statErr == nil && info != nil && (info.Mode().IsRegular() || info.IsDir())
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
	if err != nil {
		return os.IsNotExist(err)
	}
	return info.Mode().IsRegular()
}

func visibleFile(rel string) bool {
	for segment := range strings.SplitSeq(rel, string(filepath.Separator)) {
		if strings.HasPrefix(segment, ".") || strings.EqualFold(segment, "solir.yaml") {
			return false
		}
	}
	return true
}
