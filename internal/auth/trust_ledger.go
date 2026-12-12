package auth

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

type TrustEntryKind string

const (
	TrustKindWorkspaceSetup TrustEntryKind = "workspace_setup"
	TrustKindLifecycleHook  TrustEntryKind = "lifecycle_hook"
	TrustKindPluginManifest TrustEntryKind = "plugin_manifest"
)

type TrustEntryStatus string

const (
	TrustStatusUntrusted TrustEntryStatus = "untrusted"
	TrustStatusTrusted   TrustEntryStatus = "trusted"
	TrustStatusModified  TrustEntryStatus = "modified"
	TrustStatusRevoked   TrustEntryStatus = "revoked"
)

type TrustLedgerEntry struct {
	ID            string           `json:"id"`
	Kind          TrustEntryKind   `json:"kind"`
	SubjectPath   string           `json:"subjectPath"`
	ContentSHA256 string           `json:"contentSha256"`
	TrustedSHA256 string           `json:"trustedSha256,omitempty"`
	Status        TrustEntryStatus `json:"status"`
	Capabilities  []string         `json:"capabilities,omitempty"`
	UpdatedAt     string           `json:"updatedAt"`
}

type persistedTrustLedger struct {
	Version int                         `json:"version"`
	Entries map[string]TrustLedgerEntry `json:"entries"`
}

type TrustLedger struct {
	mu      sync.RWMutex
	path    string
	entries map[string]TrustLedgerEntry
}

func OpenTrustLedger(solirHome string) (*TrustLedger, error) {
	home := strings.TrimSpace(solirHome)
	if home == "" {
		return nil, errors.New("solir home directory is required")
	}
	metaDir := filepath.Join(home, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, fmt.Errorf("create trust ledger meta dir: %w", err)
	}
	ledger := &TrustLedger{
		path:    filepath.Join(metaDir, "trust_ledger.json"),
		entries: make(map[string]TrustLedgerEntry),
	}
	if err := ledger.load(); err != nil {
		return nil, err
	}
	return ledger, nil
}

func ComputeContentSHA256(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

func CanonicalPermissionFingerprint(capabilities []string) string {
	normalized := normalizeCapabilities(capabilities)
	return ComputeContentSHA256([]byte(strings.Join(normalized, "\n")))
}

func UpdateGrowsCapabilities(prevCaps, nextCaps []string) bool {
	allowed := make(map[string]struct{}, len(prevCaps))
	for _, capName := range normalizeCapabilities(prevCaps) {
		allowed[capName] = struct{}{}
	}
	for _, capName := range normalizeCapabilities(nextCaps) {
		if _, ok := allowed[capName]; !ok {
			return true
		}
	}
	return false
}

func (l *TrustLedger) Evaluate(
	id string,
	kind TrustEntryKind,
	subjectPath, currentSHA256 string,
	nextCaps []string,
) TrustLedgerEntry {
	cleanID := strings.TrimSpace(id)
	cleanPath := strings.TrimSpace(subjectPath)
	cleanHash := strings.ToLower(strings.TrimSpace(currentSHA256))
	normalizedNext := normalizeCapabilities(nextCaps)

	untrusted := TrustLedgerEntry{
		ID:            cleanID,
		Kind:          kind,
		SubjectPath:   cleanPath,
		ContentSHA256: cleanHash,
		Status:        TrustStatusUntrusted,
		Capabilities:  normalizedNext,
	}
	if l == nil || cleanID == "" {
		return untrusted
	}

	l.mu.RLock()
	rec, ok := l.entries[cleanID]
	l.mu.RUnlock()
	if !ok {
		return untrusted
	}

	entry := TrustLedgerEntry{
		ID:            rec.ID,
		Kind:          fallbackTrustKind(kind, rec.Kind),
		SubjectPath:   fallbackString(cleanPath, rec.SubjectPath),
		ContentSHA256: cleanHash,
		TrustedSHA256: rec.TrustedSHA256,
		Capabilities:  normalizedNext,
		UpdatedAt:     rec.UpdatedAt,
	}
	if rec.Status == TrustStatusRevoked {
		entry.Status = TrustStatusRevoked
		return entry
	}
	if isEntryTrustedMatch(rec, kind, cleanHash, normalizedNext) {
		entry.Status = TrustStatusTrusted
		return entry
	}
	entry.Status = TrustStatusModified
	return entry
}

func (l *TrustLedger) RequireTrusted(
	id string,
	kind TrustEntryKind,
	subjectPath, currentSHA256 string,
	nextCaps []string,
) error {
	if l == nil {
		return errors.New("trust ledger is not initialized")
	}
	entry := l.Evaluate(id, kind, subjectPath, currentSHA256, nextCaps)
	if entry.Status == TrustStatusTrusted {
		return nil
	}
	return fmt.Errorf("trust gate rejected %q (%s): status=%s", entry.ID, entry.Kind, entry.Status)
}

func (l *TrustLedger) SetTrust(
	id string,
	kind TrustEntryKind,
	subjectPath, contentSHA256 string,
	trusted bool,
	capabilities []string,
) (TrustLedgerEntry, error) {
	if l == nil {
		return TrustLedgerEntry{}, errors.New("trust ledger is not initialized")
	}
	entry, err := buildTrustEntry(id, kind, subjectPath, contentSHA256, trusted, capabilities)
	if err != nil {
		return TrustLedgerEntry{}, err
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	prev, hadPrev := l.entries[entry.ID]
	l.entries[entry.ID] = entry
	if err := l.saveLocked(); err != nil {
		restoreTrustEntry(l.entries, entry.ID, prev, hadPrev)
		return TrustLedgerEntry{}, err
	}
	return cloneTrustEntry(entry), nil
}

func (l *TrustLedger) List() []TrustLedgerEntry {
	if l == nil {
		return []TrustLedgerEntry{}
	}
	l.mu.RLock()
	defer l.mu.RUnlock()

	out := make([]TrustLedgerEntry, 0, len(l.entries))
	for _, entry := range l.entries {
		out = append(out, cloneTrustEntry(entry))
	}
	slices.SortFunc(out, func(a, b TrustLedgerEntry) int {
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

func (l *TrustLedger) load() error {
	raw, err := os.ReadFile(l.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read trust ledger: %w", err)
	}
	var persisted persistedTrustLedger
	if err := json.Unmarshal(raw, &persisted); err != nil {
		return fmt.Errorf("decode trust ledger: %w", err)
	}
	for key, entry := range persisted.Entries {
		cleanID := fallbackString(entry.ID, key)
		if cleanID == "" {
			continue
		}
		entry.ID = cleanID
		entry.ContentSHA256 = strings.ToLower(strings.TrimSpace(entry.ContentSHA256))
		entry.TrustedSHA256 = strings.ToLower(strings.TrimSpace(entry.TrustedSHA256))
		entry.Capabilities = normalizeCapabilities(entry.Capabilities)
		l.entries[cleanID] = entry
	}
	return nil
}

func (l *TrustLedger) saveLocked() error {
	payload := persistedTrustLedger{
		Version: 1,
		Entries: l.entries,
	}
	raw, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return fmt.Errorf("encode trust ledger: %w", err)
	}
	return writeFileAtomic0600(l.path, raw)
}

func buildTrustEntry(
	id string,
	kind TrustEntryKind,
	subjectPath, contentSHA256 string,
	trusted bool,
	capabilities []string,
) (TrustLedgerEntry, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return TrustLedgerEntry{}, errors.New("trust entry id is required")
	}
	if !isValidTrustEntryKind(kind) {
		return TrustLedgerEntry{}, fmt.Errorf("unsupported trust entry kind %q", kind)
	}
	cleanHash := strings.ToLower(strings.TrimSpace(contentSHA256))
	if trusted && cleanHash == "" {
		return TrustLedgerEntry{}, errors.New("trusted entry requires non-empty content sha256")
	}

	entry := TrustLedgerEntry{
		ID:            cleanID,
		Kind:          kind,
		SubjectPath:   strings.TrimSpace(subjectPath),
		ContentSHA256: cleanHash,
		Status:        TrustStatusRevoked,
		Capabilities:  normalizeCapabilities(capabilities),
		UpdatedAt:     time.Now().UTC().Format(time.RFC3339),
	}
	if trusted {
		entry.Status = TrustStatusTrusted
		entry.TrustedSHA256 = cleanHash
	}
	return entry, nil
}

func isEntryTrustedMatch(
	rec TrustLedgerEntry,
	kind TrustEntryKind,
	cleanHash string,
	normalizedNext []string,
) bool {
	if rec.Status != TrustStatusTrusted {
		return false
	}
	if kind != "" && rec.Kind != "" && rec.Kind != kind {
		return false
	}
	if cleanHash == "" || rec.TrustedSHA256 == "" {
		return false
	}
	if !constantTimeEquals(strings.ToLower(rec.TrustedSHA256), cleanHash) {
		return false
	}
	return !UpdateGrowsCapabilities(rec.Capabilities, normalizedNext)
}

func isValidTrustEntryKind(kind TrustEntryKind) bool {
	switch kind {
	case TrustKindWorkspaceSetup, TrustKindLifecycleHook, TrustKindPluginManifest:
		return true
	default:
		return false
	}
}

func fallbackTrustKind(val, fallback TrustEntryKind) TrustEntryKind {
	if val != "" {
		return val
	}
	return fallback
}

func restoreTrustEntry(entries map[string]TrustLedgerEntry, id string, prev TrustLedgerEntry, hadPrev bool) {
	if hadPrev {
		entries[id] = prev
		return
	}
	delete(entries, id)
}

func cloneTrustEntry(entry TrustLedgerEntry) TrustLedgerEntry {
	entry.Capabilities = slices.Clone(entry.Capabilities)
	return entry
}

func normalizeCapabilities(capabilities []string) []string {
	if len(capabilities) == 0 {
		return nil
	}
	out := make([]string, 0, len(capabilities))
	for _, raw := range capabilities {
		clean := strings.ToLower(strings.TrimSpace(raw))
		if clean == "" {
			continue
		}
		out = append(out, clean)
	}
	if len(out) == 0 {
		return nil
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func writeFileAtomic0600(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(dir, ".solir-auth-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	committed := false
	defer func() {
		if !committed {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmpFile.Chmod(0o600); err != nil {
		return err
	}
	if _, err := tmpFile.Write(data); err != nil {
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	committed = true
	return nil
}
