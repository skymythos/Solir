package plugins

import (
	"crypto/subtle"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const workerPathCapacity = 8

func validateWorkerWorkDir(workDir, userHome string) (string, error) {
	clean := strings.TrimSpace(workDir)
	if clean == "" {
		return "", nil
	}
	if !filepath.IsAbs(clean) {
		return "", errors.New("worker workdir must be an absolute path")
	}
	if err := sandbox.ValidateGrantPath(clean, userHome); err != nil {
		return "", fmt.Errorf("invalid worker workdir: %w", err)
	}
	return filepath.Clean(clean), nil
}

func resolveWorkerEntrypoint(entry, pluginDir, workDir string, layout *sandbox.SandboxLayout, userHome string) (string, error) {
	clean := strings.TrimSpace(entry)
	if clean == "" || containsControlChars(clean) {
		return "", errors.New("invalid plugin worker entrypoint")
	}
	if filepath.IsAbs(clean) {
		return validateExecutableFile(filepath.Clean(clean), userHome)
	}
	if resolved, ok := resolveMaterializedWorker(pluginDir, clean, userHome); ok {
		return resolved, nil
	}
	if strings.ContainsAny(clean, `/\`) {
		if workDir == "" {
			return "", errors.New("relative worker entrypoint requires workdir")
		}
		jailed, err := sandbox.ValidateJailedPath(workDir, clean)
		if err != nil {
			return "", fmt.Errorf("worker entrypoint escapes workdir: %w", err)
		}
		return validateExecutableFile(jailed, userHome)
	}
	return findExecutableOnPath(clean, layout, userHome)
}

func resolveMaterializedWorker(pluginDir, entry, userHome string) (string, bool) {
	if strings.TrimSpace(pluginDir) == "" {
		return "", false
	}
	jailed, err := sandbox.ValidateJailedPath(pluginDir, entry)
	if err != nil {
		return "", false
	}
	resolved, err := validateExecutableFile(jailed, userHome)
	if err != nil {
		return "", false
	}
	return resolved, true
}

func verifyWorkerSHA256(path, expectedSHA string) error {
	cleanExpected := strings.ToLower(strings.TrimSpace(expectedSHA))
	if cleanExpected == "" {
		return nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read worker entrypoint for sha256 verification: %w", err)
	}
	actual := auth.ComputeContentSHA256(data)
	if subtle.ConstantTimeCompare([]byte(actual), []byte(cleanExpected)) != 1 {
		return fmt.Errorf("worker entrypoint sha256 mismatch: expected %s, got %s", cleanExpected, actual)
	}
	return nil
}

func pluginDirSegment(pluginID string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(pluginID)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	seg := strings.Trim(b.String(), ".")
	if seg == "" || strings.Contains(seg, "..") {
		return "plugin"
	}
	return seg
}

func findExecutableOnPath(name string, layout *sandbox.SandboxLayout, userHome string) (string, error) {
	candidates := make([]string, 0, workerPathCapacity)
	if layout != nil {
		candidates = append(candidates, layout.BinDir())
	}
	candidates = append(candidates, filepath.SplitList(os.Getenv("PATH"))...)
	for _, dir := range candidates {
		if strings.TrimSpace(dir) == "" {
			continue
		}
		candidate := filepath.Join(dir, name)
		resolved, err := validateExecutableFile(candidate, userHome)
		if err == nil {
			return resolved, nil
		}
	}
	return "", fmt.Errorf("worker entrypoint %q not found", name)
}

func validateExecutableFile(path, userHome string) (string, error) {
	if err := sandbox.ValidateGrantPath(path, userHome); err != nil {
		return "", fmt.Errorf("forbidden worker entrypoint: %w", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("stat worker entrypoint: %w", err)
	}
	if info.IsDir() || info.Mode()&0o111 == 0 {
		return "", fmt.Errorf("worker entrypoint %q is not executable", path)
	}
	return path, nil
}

func workerBinaryGrants(workerBin, workDir, sandboxRoot string) []sandbox.PathGrant {
	if isCoveredPath(workerBin, workDir) || isCoveredPath(workerBin, sandboxRoot) {
		return nil
	}
	for _, sysDir := range []string{"/bin", "/usr", "/sbin", "/opt/homebrew"} {
		if isCoveredPath(workerBin, sysDir) {
			return nil
		}
	}
	return []sandbox.PathGrant{
		{Path: workerBin, Access: sandbox.AccessReadOnly, Scope: sandbox.ScopeOnce},
	}
}

func isCoveredPath(target, root string) bool {
	if strings.TrimSpace(root) == "" {
		return false
	}
	cleanTarget := filepath.Clean(target)
	cleanRoot := filepath.Clean(root)
	if cleanTarget == cleanRoot {
		return true
	}
	return strings.HasPrefix(cleanTarget, cleanRoot+string(filepath.Separator))
}

func capabilitiesAllowWrite(capabilities []string) bool {
	for _, capName := range capabilities {
		switch strings.ToLower(strings.TrimSpace(capName)) {
		case "workspace_write", "fs_write", "fs.write":
			return true
		}
	}
	return false
}
