package localenv

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

const sourceCandidateCapacity = 4

const (
	configSourceClaude      = "claude"
	configSourceCodex       = "codex"
	configSourceAntigravity = "antigravity"
	configSourceDesktop     = "desktop"
	importCategoryAgentsMD  = "agents_md"
	importCategoryMCPServer = "mcp_server"
	importCategorySkill     = "skill"
	importCategoryHook      = "hook"
	importCategoryMemory    = "memory"

	maxImportPreviewRunes = 160
	maxMemoryImportFiles  = 50
	maxImportFileBytes    = 2 << 20
	defaultSkillDescText  = "Discovered from local skill directory following SKILL.md"
)

type scannedImportCandidate struct {
	proto      *clefpb.ConfigImportCandidate
	rawContent []byte
	hook       *importedHookRecord
}

type importedConfigManifest struct {
	Version int                             `json:"version"`
	Entries map[string]importedConfigRecord `json:"entries"`
}

type importedConfigRecord struct {
	ID            string `json:"id"`
	Source        string `json:"source"`
	Category      string `json:"category"`
	Name          string `json:"name"`
	SourcePath    string `json:"sourcePath"`
	TargetPath    string `json:"targetPath,omitempty"`
	ContentSHA256 string `json:"contentSha256"`
	ImportedAt    string `json:"importedAt"`
}

type importedHookRecord struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Event      string   `json:"event"`
	Command    string   `json:"command"`
	Args       []string `json:"args"`
	Matcher    string   `json:"matcher,omitempty"`
	SourcePath string   `json:"sourcePath"`
	Enabled    bool     `json:"enabled"`
}

func PreviewConfigImport(
	userHome, solirHome string,
	sources []string,
	grant sandbox.DiscoveryGrant,
) *clefpb.ConfigImportPreviewResponse {
	resp, _ := scanConfigImport(userHome, solirHome, sources, grant)
	return resp
}

func ApplyConfigImport(
	userHome, solirHome, targetProjectDir string,
	candidateIDs []string,
	grant sandbox.DiscoveryGrant,
) (*clefpb.ConfigImportApplyResponse, error) {
	if !grant.Valid() {
		return nil, errors.New("host discovery grant is required to import local CLI configs")
	}
	cleanUserHome := strings.TrimSpace(userHome)
	if cleanUserHome == "" {
		return nil, errors.New("user home directory is required to import local CLI configs")
	}
	cleanSolirHome := strings.TrimSpace(solirHome)
	if cleanSolirHome == "" {
		return nil, errors.New("solir home directory is required to import local CLI configs")
	}
	cleanTargetDir := strings.TrimSpace(targetProjectDir)

	preview, scanned := scanConfigImport(cleanUserHome, cleanSolirHome, nil, grant)
	if !preview.DiscoveryGranted {
		return nil, errors.New("host discovery grant is required to import local CLI configs")
	}
	manifest, err := loadImportedConfigManifestStrict(cleanSolirHome)
	if err != nil {
		return nil, err
	}
	hooks, err := loadImportedHooksStrict(cleanSolirHome)
	if err != nil {
		return nil, err
	}
	selected, skippedCount, warnings := selectImportCandidates(scanned, candidateIDs, cleanTargetDir)

	resp, hooksDirty, manifestDirty, err := applySelectedCandidates(
		selected, cleanSolirHome, cleanTargetDir, &manifest, &hooks, skippedCount, warnings,
	)
	if err != nil {
		return nil, err
	}
	if err := persistImportState(cleanSolirHome, manifest, manifestDirty, hooks, hooksDirty); err != nil {
		return nil, err
	}
	return resp, nil
}

func applySelectedCandidates(
	selected []scannedImportCandidate,
	solirHome, targetProjectDir string,
	manifest *importedConfigManifest,
	hooks *[]importedHookRecord,
	skippedCount int32,
	warnings []string,
) (*clefpb.ConfigImportApplyResponse, bool, bool, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	var importedCount int32
	importedIDs := make([]string, 0, len(selected))
	hooksDirty := false
	manifestDirty := false

	for _, item := range selected {
		targetPath, warnMsg, err := applySingleImportCandidate(item, solirHome, targetProjectDir, hooks)
		if err != nil {
			return nil, false, false, err
		}
		if warnMsg != "" {
			warnings = append(warnings, warnMsg)
		}
		if item.proto.Category == importCategoryHook {
			hooksDirty = true
		}
		manifest.Entries[item.proto.Id] = importedConfigRecord{
			ID:            item.proto.Id,
			Source:        item.proto.Source,
			Category:      item.proto.Category,
			Name:          item.proto.Name,
			SourcePath:    item.proto.SourcePath,
			TargetPath:    targetPath,
			ContentSHA256: item.proto.ContentSha256,
			ImportedAt:    now,
		}
		manifestDirty = true
		importedIDs = append(importedIDs, item.proto.Id)
		importedCount++
	}

	resp := &clefpb.ConfigImportApplyResponse{
		ImportedCount: importedCount,
		SkippedCount:  skippedCount,
		ImportedIds:   importedIDs,
		Warnings:      warnings,
	}
	return resp, hooksDirty, manifestDirty, nil
}

func persistImportState(
	solirHome string,
	manifest importedConfigManifest,
	manifestDirty bool,
	hooks []importedHookRecord,
	hooksDirty bool,
) error {
	if hooksDirty {
		if err := statefile.WriteJSON(importedHooksPath(solirHome), hooks); err != nil {
			return fmt.Errorf("write imported hooks: %w", err)
		}
	}
	if manifestDirty {
		if err := statefile.WriteJSON(importedConfigsPath(solirHome), manifest); err != nil {
			return fmt.Errorf("write imported configs: %w", err)
		}
	}
	return nil
}

func selectImportCandidates(
	scanned []scannedImportCandidate,
	candidateIDs []string,
	targetProjectDir string,
) ([]scannedImportCandidate, int32, []string) {
	if len(candidateIDs) == 0 {
		return selectUnimportedCandidates(scanned)
	}
	byID := make(map[string]scannedImportCandidate, len(scanned))
	for _, item := range scanned {
		byID[item.proto.Id] = item
	}
	requested := make(map[string]bool, len(candidateIDs))
	var skipped int32
	var warnings []string
	for _, rawID := range candidateIDs {
		id := strings.TrimSpace(rawID)
		if id == "" || requested[id] {
			continue
		}
		requested[id] = true
		if _, exists := byID[id]; !exists {
			skipped++
			warnings = append(warnings, fmt.Sprintf("import candidate %s not found", id))
		}
	}
	selected := make([]scannedImportCandidate, 0, len(requested))
	for _, item := range scanned {
		if !requested[item.proto.Id] {
			continue
		}
		if item.proto.AlreadyImported && !needsProjectMarkdownCopy(item, targetProjectDir) {
			skipped++
			continue
		}
		selected = append(selected, item)
	}
	return selected, skipped, warnings
}

func selectUnimportedCandidates(scanned []scannedImportCandidate) ([]scannedImportCandidate, int32, []string) {
	selected := make([]scannedImportCandidate, 0, len(scanned))
	var skipped int32
	for _, item := range scanned {
		if item.proto.AlreadyImported {
			skipped++
			continue
		}
		selected = append(selected, item)
	}
	return selected, skipped, nil
}

func needsProjectMarkdownCopy(item scannedImportCandidate, targetProjectDir string) bool {
	if targetProjectDir == "" {
		return false
	}
	cat := item.proto.Category
	if cat != importCategoryAgentsMD && cat != importCategoryMemory {
		return false
	}
	dest := filepath.Join(targetProjectDir, ".solir", "imported", sanitizedMarkdownFileName(item.proto.Name))
	existing, ok := readBoundedFile(dest)
	if !ok {
		return true
	}
	return auth.ComputeContentSHA256(existing) != item.proto.ContentSha256
}

func applySingleImportCandidate(
	item scannedImportCandidate,
	solirHome, targetProjectDir string,
	hooks *[]importedHookRecord,
) (string, string, error) {
	switch item.proto.Category {
	case importCategoryAgentsMD, importCategoryMemory:
		targetPath, err := copyImportedMarkdown(item, solirHome, targetProjectDir)
		return targetPath, "", err
	case importCategorySkill, importCategoryMCPServer:
		return importedConfigsPath(solirHome), "", nil
	case importCategoryHook:
		if item.hook == nil {
			return "", "", fmt.Errorf("hook candidate %s is missing hook specification", item.proto.Id)
		}
		upsertImportedHook(hooks, *item.hook)
		warning := fmt.Sprintf("imported hook %s requires explicit trust approval before execution", item.proto.Name)
		return importedHooksPath(solirHome), warning, nil
	default:
		return "", "", fmt.Errorf("unsupported import category %q", item.proto.Category)
	}
}

func copyImportedMarkdown(item scannedImportCandidate, solirHome, targetProjectDir string) (string, error) {
	fileName := sanitizedMarkdownFileName(item.proto.Name)
	solirDest := filepath.Join(solirHome, "imported", item.proto.Source, item.proto.Category, fileName)
	if err := statefile.Write(solirDest, item.rawContent, 0o600); err != nil {
		return "", fmt.Errorf("write imported markdown %s: %w", solirDest, err)
	}
	if targetProjectDir == "" {
		return solirDest, nil
	}
	projectDest := filepath.Join(targetProjectDir, ".solir", "imported", fileName)
	if err := statefile.Write(projectDest, item.rawContent, 0o600); err != nil {
		return "", fmt.Errorf("write project imported markdown %s: %w", projectDest, err)
	}
	return solirDest, nil
}

func upsertImportedHook(hooks *[]importedHookRecord, rec importedHookRecord) {
	for i := range *hooks {
		if (*hooks)[i].ID == rec.ID {
			(*hooks)[i] = rec
			return
		}
	}
	*hooks = append(*hooks, rec)
}

func loadImportedConfigManifest(solirHome string) importedConfigManifest {
	empty := importedConfigManifest{
		Version: 1,
		Entries: make(map[string]importedConfigRecord),
	}
	if solirHome == "" {
		return empty
	}
	manifest, err := loadImportedConfigManifestStrict(solirHome)
	if err != nil {
		return empty
	}
	return manifest
}

func loadImportedConfigManifestStrict(solirHome string) (importedConfigManifest, error) {
	manifest := importedConfigManifest{
		Version: 1,
		Entries: make(map[string]importedConfigRecord),
	}
	raw, err := os.ReadFile(importedConfigsPath(solirHome))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return manifest, nil
		}
		return manifest, fmt.Errorf("read imported configs manifest: %w", err)
	}
	if strings.TrimSpace(string(raw)) == "" {
		return manifest, nil
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return manifest, fmt.Errorf("parse imported configs manifest: %w", err)
	}
	if manifest.Version == 0 {
		manifest.Version = 1
	}
	if manifest.Entries == nil {
		manifest.Entries = make(map[string]importedConfigRecord)
	}
	return manifest, nil
}

func loadImportedHooksStrict(solirHome string) ([]importedHookRecord, error) {
	raw, err := os.ReadFile(importedHooksPath(solirHome))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []importedHookRecord{}, nil
		}
		return nil, fmt.Errorf("read imported hooks: %w", err)
	}
	if strings.TrimSpace(string(raw)) == "" {
		return []importedHookRecord{}, nil
	}
	var hooks []importedHookRecord
	if err := json.Unmarshal(raw, &hooks); err != nil {
		return nil, fmt.Errorf("parse imported hooks: %w", err)
	}
	return hooks, nil
}

func importedConfigsPath(solirHome string) string {
	return filepath.Join(solirHome, "meta", "imported_configs.json")
}

func importedHooksPath(solirHome string) string {
	return filepath.Join(solirHome, "meta", "imported_hooks.json")
}

func normalizeImportSources(sources []string) []string {
	if len(sources) == 0 {
		return []string{configSourceClaude, configSourceCodex, configSourceAntigravity, configSourceDesktop}
	}
	seen := make(map[string]bool, sourceCandidateCapacity)
	out := make([]string, 0, sourceCandidateCapacity)
	for _, raw := range sources {
		src := strings.ToLower(strings.TrimSpace(raw))
		switch src {
		case configSourceClaude, configSourceCodex, configSourceAntigravity, configSourceDesktop:
		default:
			continue
		}
		if seen[src] {
			continue
		}
		seen[src] = true
		out = append(out, src)
	}
	return out
}

func readBoundedFile(path string) ([]byte, bool) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false
	}
	defer func() {
		_ = f.Close()
	}()
	info, err := f.Stat()
	if err != nil || info.IsDir() || info.Size() > maxImportFileBytes {
		return nil, false
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxImportFileBytes+1))
	if err != nil || len(raw) > maxImportFileBytes {
		return nil, false
	}
	return raw, true
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func cleanStringSlice(in []string) []string {
	out := make([]string, 0, len(in))
	for _, item := range in {
		if trimmed := strings.TrimSpace(item); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
