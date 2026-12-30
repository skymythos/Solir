package toolchain

import (
	"path/filepath"
	"strings"
)

func PreferDeveloperTools(env []string) {
	for i, entry := range env {
		path, ok := strings.CutPrefix(entry, "PATH=")
		if !ok {
			continue
		}
		const tools = "/Library/Developer/CommandLineTools/usr/bin:/Applications/Xcode.app/Contents/Developer/usr/bin"
		expanded := strings.Replace(":"+path+":", ":/usr/bin:", ":"+tools+":/usr/bin:", 1)
		env[i] = "PATH=" + expanded[1:len(expanded)-1]
		return
	}
}

func WithReplacedEnv(base []string, key, val string) []string {
	prefix := key + "="
	out := make([]string, 0, len(base)+1)
	for _, entry := range base {
		if strings.HasPrefix(entry, prefix) {
			continue
		}
		out = append(out, entry)
	}
	return append(out, prefix+val)
}

func EscapeSBPLString(raw string) (string, bool) {
	if raw == "" || strings.ContainsAny(raw, "\x00\r\n") {
		return "", false
	}
	escaped := strings.ReplaceAll(raw, `\`, `\\`)
	escaped = strings.ReplaceAll(escaped, `"`, `\"`)
	return escaped, true
}

func ResolveCompanionBundleRoots(cleanBin string, resolveAncestor func(string) string) []string {
	dir := filepath.Dir(cleanBin)
	slashedDir := filepath.ToSlash(dir)
	if strings.HasSuffix(slashedDir, "/Contents/Resources/codex-cli/bin") {
		return []string{filepath.Dir(dir)}
	}
	if strings.HasSuffix(slashedDir, "/Contents/Resources/codex-cli") {
		return []string{dir}
	}
	if strings.Contains(slashedDir, "/Application Support/Claude/claude-code/") {
		return []string{dir}
	}
	if filepath.Base(dir) != "bin" {
		return nil
	}
	return resolveNPMCompanionRoots(cleanBin, dir, resolveAncestor)
}

func resolveNPMCompanionRoots(cleanBin, binDir string, resolveAncestor func(string) string) []string {
	pkgs := npmCompanionPackages(filepath.Base(cleanBin))
	if len(pkgs) == 0 {
		return nil
	}
	modulesRoot := filepath.Join(resolveAncestor(filepath.Dir(binDir)), "lib", "node_modules")
	primaryRoot := filepath.Join(modulesRoot, filepath.FromSlash(pkgs[0]))
	resolved, err := filepath.EvalSymlinks(cleanBin)
	if err != nil || !strings.HasPrefix(resolved, primaryRoot+string(filepath.Separator)) {
		return nil
	}
	roots := []string{primaryRoot}
	for _, extraPkg := range pkgs[1:] {
		extraRoot := filepath.Join(modulesRoot, filepath.FromSlash(extraPkg))
		if IsExistingDir(extraRoot) {
			roots = append(roots, extraRoot)
		}
	}
	return roots
}

func npmCompanionPackages(binName string) []string {
	switch binName {
	case "codex":
		return []string{"@openai/codex", "@openai/codex-darwin-arm64", "@openai/codex-darwin-x64"}
	case "claude":
		return []string{"@anthropic-ai/claude-code"}
	case "gemini":
		return []string{"@google/gemini-cli"}
	case "opencode":
		return []string{"opencode-ai", "opencode-darwin-arm64", "opencode-darwin-x64"}
	case "pi":
		return []string{"@mariozechner/pi-coding-agent"}
	case "qwen":
		return []string{"@qwen-code/qwen-code"}
	case "dsh":
		return []string{"@deepseek-ai/dsh"}
	default:
		return nil
	}
}
