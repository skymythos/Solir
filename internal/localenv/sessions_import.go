package localenv

import (
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	sessionSourceCapacity = 3
	ellipsisRunes         = len("...")
)

const (
	maxSessionImportFileBytes  = 64 << 20
	maxSessionImportCandidates = 100
	maxSessionTitleRunes       = 64
	sessionTimestampMillisMin  = int64(1_000_000_000_000)
)

type ImportedSessionMessage struct {
	Role          string
	Content       string
	TimestampUnix int64
}

type ExternalSessionCandidate struct {
	ID              string
	Source          string
	Title           string
	SourcePath      string
	ProjectCWD      string
	Preview         string
	MessageCount    int32
	UpdatedAtUnix   int64
	AlreadyImported bool
}

func PreviewExternalSessions(
	homeDir string,
	grant sandbox.DiscoveryGrant,
	sources []string,
	importedIDs map[string]bool,
) ([]ExternalSessionCandidate, error) {
	if !grant.AllowsPathScan() {
		return nil, nil
	}
	cleanHome := strings.TrimSpace(homeDir)
	if cleanHome == "" {
		return nil, nil
	}
	realHome, err := resolveRealHome(cleanHome)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}

	activeSources := normalizeSessionImportSources(sources)
	files := discoverExternalSessionFiles(realHome, activeSources)
	candidates := make([]ExternalSessionCandidate, 0, min(len(files), maxSessionImportCandidates))
	for _, file := range files {
		cand, _, ok := loadCandidateFromFile(realHome, file)
		if !ok {
			continue
		}
		if importedIDs != nil && importedIDs[cand.ID] {
			cand.AlreadyImported = true
		}
		candidates = append(candidates, cand)
	}
	slices.SortFunc(candidates, compareExternalSessionCandidates)
	if len(candidates) > maxSessionImportCandidates {
		candidates = candidates[:maxSessionImportCandidates]
	}
	return candidates, nil
}

func LoadExternalSessionMessages(
	homeDir string,
	grant sandbox.DiscoveryGrant,
	candidateID string,
	sources []string,
) (ExternalSessionCandidate, []ImportedSessionMessage, error) {
	if !grant.AllowsPathScan() {
		return ExternalSessionCandidate{}, nil, errors.New("host discovery permission has not been granted")
	}
	cleanHome := strings.TrimSpace(homeDir)
	if cleanHome == "" {
		return ExternalSessionCandidate{}, nil, errors.New("home directory is required")
	}
	cleanID := strings.TrimSpace(candidateID)
	if cleanID == "" {
		return ExternalSessionCandidate{}, nil, errors.New("candidate_id is required")
	}
	realHome, err := resolveRealHome(cleanHome)
	if err != nil {
		return ExternalSessionCandidate{}, nil, err
	}

	activeSources := normalizeSessionImportSources(sources)
	files := discoverExternalSessionFiles(realHome, activeSources)
	for _, file := range files {
		if file.id != cleanID {
			continue
		}
		cand, msgs, ok := loadCandidateFromFile(realHome, file)
		if !ok {
			return ExternalSessionCandidate{}, nil, fmt.Errorf("external session candidate %q could not be parsed", cleanID)
		}
		return cand, msgs, nil
	}
	return ExternalSessionCandidate{}, nil, fmt.Errorf("external session candidate %q not found: %w", cleanID, os.ErrNotExist)
}

func resolveRealHome(cleanHome string) (string, error) {
	resolved, err := filepath.EvalSymlinks(cleanHome)
	if err != nil {
		return "", err
	}
	return filepath.Clean(resolved), nil
}

func normalizeSessionImportSources(sources []string) []string {
	if len(sources) == 0 {
		return []string{configSourceClaude, configSourceCodex, configSourceAntigravity}
	}
	seen := make(map[string]bool, sessionSourceCapacity)
	out := make([]string, 0, sessionSourceCapacity)
	for _, raw := range sources {
		src := canonicalSessionSource(raw)
		if src == "" || seen[src] {
			continue
		}
		seen[src] = true
		out = append(out, src)
	}
	return out
}

func canonicalSessionSource(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case configSourceClaude:
		return configSourceClaude
	case configSourceCodex:
		return configSourceCodex
	case configSourceAntigravity, "agy":
		return configSourceAntigravity
	default:
		return ""
	}
}

func loadCandidateFromFile(
	realHome string,
	file discoveredSessionFile,
) (ExternalSessionCandidate, []ImportedSessionMessage, bool) {
	raw, ok := readBoundedContainedSessionFile(realHome, file.path)
	if !ok {
		return ExternalSessionCandidate{}, nil, false
	}
	var parsed parsedExternalSession
	switch file.source {
	case configSourceClaude:
		parsed = parseClaudeSessionJSONL(raw)
	case configSourceCodex:
		parsed = parseCodexSessionJSONL(raw)
	case configSourceAntigravity:
		parsed = parseAntigravitySessionJSON(raw)
	default:
		return ExternalSessionCandidate{}, nil, false
	}
	if len(parsed.messages) == 0 {
		return ExternalSessionCandidate{}, nil, false
	}
	updatedAt := parsed.updatedAtUnix
	if updatedAt <= 0 {
		updatedAt = file.modTimeSec
	}
	cand := ExternalSessionCandidate{
		ID:            file.id,
		Source:        file.source,
		Title:         buildSessionTitle(parsed.title, parsed.messages, file.path),
		SourcePath:    file.path,
		ProjectCWD:    strings.TrimSpace(parsed.projectCWD),
		Preview:       buildSessionPreview(parsed.messages),
		MessageCount:  clampSessionInt32(len(parsed.messages)),
		UpdatedAtUnix: updatedAt,
	}
	return cand, parsed.messages, true
}

func maxTimestamp(values ...int64) int64 {
	var best int64
	for _, v := range values {
		if v > best {
			best = v
		}
	}
	return best
}

func buildSessionTitle(explicitTitle string, msgs []ImportedSessionMessage, filePath string) string {
	if trimmed := strings.TrimSpace(explicitTitle); trimmed != "" {
		return truncateSessionRunes(trimmed, maxSessionTitleRunes)
	}
	for _, m := range msgs {
		if m.Role == "user" && strings.TrimSpace(m.Content) != "" {
			return truncateSessionRunes(m.Content, maxSessionTitleRunes)
		}
	}
	for _, m := range msgs {
		if strings.TrimSpace(m.Content) != "" {
			return truncateSessionRunes(m.Content, maxSessionTitleRunes)
		}
	}
	stem := strings.TrimSuffix(filepath.Base(filePath), filepath.Ext(filePath))
	return truncateSessionRunes(stem, maxSessionTitleRunes)
}

func buildSessionPreview(msgs []ImportedSessionMessage) string {
	for _, msg := range slices.Backward(msgs) {
		if preview := formatImportPreview(msg.Content); preview != "" {
			return preview
		}
	}
	return ""
}

func truncateSessionRunes(raw string, maxRunes int) string {
	single := strings.Join(strings.Fields(raw), " ")
	runes := []rune(single)
	if len(runes) <= maxRunes {
		return single
	}
	if maxRunes <= ellipsisRunes {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-ellipsisRunes]) + "..."
}

func compareExternalSessionCandidates(a, b ExternalSessionCandidate) int {
	if a.UpdatedAtUnix > b.UpdatedAtUnix {
		return -1
	}
	if a.UpdatedAtUnix < b.UpdatedAtUnix {
		return 1
	}
	return strings.Compare(a.ID, b.ID)
}

func clampSessionInt32(n int) int32 {
	if n > math.MaxInt32 {
		return math.MaxInt32
	}
	if n < math.MinInt32 {
		return math.MinInt32
	}
	return int32(n)
}
