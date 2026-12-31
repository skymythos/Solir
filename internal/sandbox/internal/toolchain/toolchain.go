package toolchain

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

var UserRelDirs = []string{
	".local/bin",
	".local/share/uv",
	".local/share/mise",
	".local/share/fnm",
	".local/share/claude",
	".npm-global",
	".nvm",
	".fnm",
	".volta",
	".bun",
	".pyenv",
	".rustup",
	".cargo/bin",
	".elan",
	".asdf",
	".rbenv",
	".sdkman",
}

var directUserBinRelDirs = []string{
	".local/bin",
	".claude/local",
	".npm-global/bin",
	".bun/bin",
	".volta/bin",
	".cargo/bin",
	".elan/bin",
}

var versionManagerShimRelDirs = []string{
	".local/share/mise/shims",
	".asdf/shims",
	".pyenv/shims",
	".rbenv/shims",
}

var hostPackageManagerBinDirs = []string{
	"/opt/homebrew/bin",
	"/opt/homebrew/sbin",
	"/usr/local/bin",
}

var baseSystemBinDirs = []string{
	"/usr/bin",
	"/bin",
	"/usr/sbin",
	"/sbin",
}

type pathListBuilder struct {
	seen    map[string]bool
	entries []string
}

func newPathListBuilder() pathListBuilder {
	return pathListBuilder{seen: make(map[string]bool)}
}

func (b *pathListBuilder) add(raw string) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return
	}
	clean := filepath.Clean(trimmed)
	if clean == "" || clean == "." || b.seen[clean] {
		return
	}
	b.seen[clean] = true
	b.entries = append(b.entries, clean)
}

func (b *pathListBuilder) addAll(dirs []string) {
	for _, dir := range dirs {
		b.add(dir)
	}
}

func BuildCommandPath(extraFront []string, inheritedPath, userHome string, includeHostToolchains bool, validate func(string, string) error) string {
	b := newPathListBuilder()
	b.addAll(extraFront)
	regular, system, fallbacks := partitionPathEntries(inheritedPath)
	b.addAll(regular)
	if includeHostToolchains {
		b.addAll(HostUserBinDirs(userHome, validate))
		b.addAll(HostSystemBinDirs())
	}
	b.addAll(system)
	if includeHostToolchains {
		b.addAll(existingDirs(baseSystemBinDirs))
	}
	b.addAll(fallbacks)
	if includeHostToolchains {
		b.addAll(HostShimDirs(userHome, validate))
	}
	return strings.Join(b.entries, string(os.PathListSeparator))
}

func partitionPathEntries(rawPath string) ([]string, []string, []string) {
	var regular, system, fallbacks []string
	for _, entry := range filepath.SplitList(rawPath) {
		trimmed := strings.TrimSpace(entry)
		if trimmed == "" {
			continue
		}
		clean := filepath.Clean(trimmed)
		if isFallbackBinDir(clean) {
			fallbacks = append(fallbacks, clean)
			continue
		}
		if isBaseSystemBinDir(clean) {
			system = append(system, clean)
			continue
		}
		regular = append(regular, clean)
	}
	return regular, system, fallbacks
}

func isFallbackBinDir(cleanDir string) bool {
	slashed := filepath.ToSlash(cleanDir)
	if strings.HasSuffix(slashed, "/dependencies/bin/fallback") {
		return true
	}
	for _, rel := range versionManagerShimRelDirs {
		if strings.HasSuffix(slashed, "/"+rel) {
			return true
		}
	}
	return false
}

func isBaseSystemBinDir(cleanDir string) bool {
	return slices.Contains(baseSystemBinDirs, filepath.ToSlash(cleanDir))
}

func BinaryCompanionBinDirs(binaryPath string) []string {
	trimmed := strings.TrimSpace(binaryPath)
	if !filepath.IsAbs(trimmed) {
		return nil
	}
	clean := filepath.Clean(trimmed)
	b := newPathListBuilder()
	b.add(filepath.Dir(clean))
	resolved, err := filepath.EvalSymlinks(clean)
	if err != nil || resolved == "" {
		return b.entries
	}
	b.add(filepath.Dir(resolved))
	if prefixBin := nodeModulesPrefixBin(resolved); prefixBin != "" {
		b.add(prefixBin)
	}
	return b.entries
}

func nodeModulesPrefixBin(resolved string) string {
	prefix, _, ok := strings.Cut(filepath.ToSlash(resolved), "/lib/node_modules/")
	if !ok || prefix == "" {
		return ""
	}
	cand := filepath.Join(filepath.FromSlash(prefix), "bin")
	if !IsExistingDir(cand) {
		return ""
	}
	return cand
}

func HostUserBinDirs(userHome string, validate func(string, string) error) []string {
	trimmed := strings.TrimSpace(userHome)
	if trimmed == "" {
		return nil
	}
	cleanHome := filepath.Clean(trimmed)
	b := newPathListBuilder()
	b.addAll(miseInstallBinDirs(cleanHome, validate))
	b.addAll(nvmNodeBinDirs(cleanHome, validate))
	for _, rel := range directUserBinRelDirs {
		cand := filepath.Join(cleanHome, filepath.FromSlash(rel))
		if validate(cand, cleanHome) != nil || !IsExistingDir(cand) {
			continue
		}
		b.add(cand)
	}
	return b.entries
}

func HostSystemBinDirs() []string {
	return existingDirs(hostPackageManagerBinDirs)
}

func HostShimDirs(userHome string, validate func(string, string) error) []string {
	trimmed := strings.TrimSpace(userHome)
	if trimmed == "" {
		return nil
	}
	cleanHome := filepath.Clean(trimmed)
	var out []string
	for _, rel := range versionManagerShimRelDirs {
		cand := filepath.Join(cleanHome, filepath.FromSlash(rel))
		if validate(cand, cleanHome) != nil || !IsExistingDir(cand) {
			continue
		}
		out = append(out, cand)
	}
	return out
}

func existingDirs(candidates []string) []string {
	var out []string
	for _, cand := range candidates {
		if IsExistingDir(cand) {
			out = append(out, cand)
		}
	}
	return out
}

func miseInstallBinDirs(userHome string, validate func(string, string) error) []string {
	installsRoot := filepath.Join(userHome, ".local", "share", "mise", "installs")
	entries, err := os.ReadDir(installsRoot)
	if err != nil {
		return nil
	}
	var out []string
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		binDir := resolveMiseToolBinDir(filepath.Join(installsRoot, entry.Name()), userHome, validate)
		if binDir != "" {
			out = append(out, binDir)
		}
	}
	return out
}

func resolveMiseToolBinDir(toolDir, userHome string, validate func(string, string) error) string {
	verDir := resolveMiseVersionDir(toolDir)
	if verDir == "" {
		return ""
	}
	binDir := candidateBinWithinInstall(verDir)
	if binDir == "" || validate(binDir, userHome) != nil {
		return ""
	}
	return binDir
}

func resolveMiseVersionDir(toolDir string) string {
	for _, alias := range []string{"global", "latest", "vlatest"} {
		resolved, err := filepath.EvalSymlinks(filepath.Join(toolDir, alias))
		if err == nil && IsExistingDir(resolved) {
			return resolved
		}
	}
	return highestVersionSubdir(toolDir)
}

func highestVersionSubdir(root string) string {
	for _, name := range sortedVersionEntryNames(root) {
		resolved, err := filepath.EvalSymlinks(filepath.Join(root, name))
		if err == nil && IsExistingDir(resolved) {
			return resolved
		}
	}
	return ""
}

func sortedVersionEntryNames(root string) []string {
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var names []string
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), ".") {
			names = append(names, entry.Name())
		}
	}
	slices.SortFunc(names, compareVersionNamesDesc)
	return names
}

func candidateBinWithinInstall(verDir string) string {
	directBin := filepath.Join(verDir, "bin")
	if IsExistingDir(directBin) {
		return directBin
	}
	if nested := nestedArchiveBinDir(verDir); nested != "" {
		return nested
	}
	if hasExecutableFile(verDir) {
		return verDir
	}
	return ""
}

func nestedArchiveBinDir(verDir string) string {
	entries, err := os.ReadDir(verDir)
	if err != nil {
		return ""
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") || !entry.IsDir() {
			continue
		}
		subDir := filepath.Join(verDir, entry.Name())
		subBin := filepath.Join(subDir, "bin")
		if IsExistingDir(subBin) {
			return subBin
		}
		if hasExecutableFile(subDir) {
			return subDir
		}
	}
	return ""
}

func hasExecutableFile(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		info, statErr := entry.Info()
		if statErr == nil && info.Mode()&0o111 != 0 {
			return true
		}
	}
	return false
}

func nvmNodeBinDirs(userHome string, validate func(string, string) error) []string {
	nodesRoot := filepath.Join(userHome, ".nvm", "versions", "node")
	var out []string
	for _, name := range sortedVersionEntryNames(nodesRoot) {
		binDir := filepath.Join(nodesRoot, name, "bin")
		if IsExistingDir(binDir) && validate(binDir, userHome) == nil {
			out = append(out, binDir)
		}
	}
	return out
}

func compareVersionNamesDesc(a, b string) int {
	pa := splitVersionTokens(a)
	pb := splitVersionTokens(b)
	limit := min(len(pa), len(pb))
	for i := range limit {
		if cmp := compareVersionTokenDesc(pa[i], pb[i]); cmp != 0 {
			return cmp
		}
	}
	if len(pa) != len(pb) {
		if len(pa) > len(pb) {
			return -1
		}
		return 1
	}
	return strings.Compare(b, a)
}

func splitVersionTokens(raw string) []string {
	trimmed := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	return strings.FieldsFunc(trimmed, func(r rune) bool {
		return r == '.' || r == '-' || r == '+'
	})
}

func compareVersionTokenDesc(a, b string) int {
	na, errA := strconv.Atoi(a)
	nb, errB := strconv.Atoi(b)
	if errA == nil && errB == nil {
		if na > nb {
			return -1
		}
		if na < nb {
			return 1
		}
		return 0
	}
	return strings.Compare(b, a)
}

func ApplyHostEnv(base map[string]string, offline bool, userHome, workDir, profileHome string, withinRoot func(string, string) bool) {
	if offline || strings.TrimSpace(userHome) == "" {
		return
	}
	cleanHome := filepath.Clean(userHome)
	applyMiseSandboxEnv(base, cleanHome, workDir, profileHome, withinRoot)
	rustupHome := filepath.Join(cleanHome, ".rustup")
	if IsExistingDir(rustupHome) {
		base["RUSTUP_HOME"] = rustupHome
	}
	uvPython := filepath.Join(cleanHome, ".local", "share", "uv", "python")
	if IsExistingDir(uvPython) {
		base["UV_PYTHON_INSTALL_DIR"] = uvPython
	}
}

func applyMiseSandboxEnv(base map[string]string, userHome, workDir, profileHome string, withinRoot func(string, string) bool) {
	miseData := filepath.Join(userHome, ".local", "share", "mise")
	if !IsExistingDir(miseData) {
		return
	}
	base["MISE_DATA_DIR"] = miseData
	base["MISE_CACHE_DIR"] = filepath.Join(profileHome, ".cache", "mise")
	base["MISE_STATE_DIR"] = filepath.Join(profileHome, ".local", "state", "mise")
	base["MISE_CONFIG_DIR"] = filepath.Join(profileHome, ".config", "mise")
	base["MISE_GLOBAL_CONFIG_FILE"] = filepath.Join(profileHome, ".config", "mise", "config.toml")
	base["MISE_IGNORED_CONFIG_PATHS"] = filepath.Join(userHome, ".config", "mise")
	cleanWorkDir := strings.TrimSpace(workDir)
	if cleanWorkDir != "" && withinRoot(filepath.Clean(cleanWorkDir), userHome) {
		base["MISE_CEILING_PATHS"] = filepath.Clean(cleanWorkDir)
	}
}

func IsExistingDir(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info != nil && info.IsDir()
}
