package sandbox

import (
	"cmp"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	maxProfileIDBytes   = 64
	maxProfileSlugBytes = 48
	profileIDLimit      = 10000
)

func normalizePolicyProfiles(st *PersistedPolicy) {
	if st.DefaultCooldownSeconds <= 0 {
		st.DefaultCooldownSeconds = DefaultProfileCooldownSeconds
	}
	if st.AutoSwitchByTool == nil {
		st.AutoSwitchByTool = make(map[string]bool)
	}
	if st.FailoverOrderByTool == nil {
		st.FailoverOrderByTool = make(map[string][]string)
	}
	cleaned := make([]ProfileMeta, 0, len(st.Profiles)+1)
	seen := make(map[string]bool, len(st.Profiles)+1)
	hasDefault := false
	for _, p := range st.Profiles {
		id, err := validateProfileID(p.ID)
		if err != nil || seen[id] {
			continue
		}
		seen[id] = true
		p.ID = id
		p.Name = normalizeProfileName(id, p.Name)
		p.EmailHint = strings.TrimSpace(p.EmailHint)
		p.CooldownReason = strings.TrimSpace(p.CooldownReason)
		if id == "default" {
			hasDefault = true
		}
		cleaned = append(cleaned, p)
	}
	if !hasDefault {
		cleaned = append([]ProfileMeta{{ID: "default", Name: "Default", Priority: 0}}, cleaned...)
	}
	st.Profiles = cleaned
	activeID, err := validateProfileID(st.ActiveProfileID)
	if err != nil || !hasProfileID(st.Profiles, activeID) {
		st.ActiveProfileID = "default"
		return
	}
	st.ActiveProfileID = activeID
}

func normalizeProfileName(id, rawName string) string {
	name := strings.TrimSpace(rawName)
	if name != "" {
		return name
	}
	if id == "default" {
		return "Default"
	}
	return id
}

func hasProfileID(profiles []ProfileMeta, target string) bool {
	for _, p := range profiles {
		if p.ID == target {
			return true
		}
	}
	return false
}

func validateProfileID(raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		return "", errors.New("profile id is required")
	}
	if len(id) > maxProfileIDBytes || sanitizeSegment(id, "") != id {
		return "", fmt.Errorf("invalid profile id %q", raw)
	}
	for _, r := range id {
		if !isProfileIDRune(r) {
			return "", fmt.Errorf("invalid profile id %q", raw)
		}
	}
	return id, nil
}

func isProfileIDRune(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_'
}

func slugifyProfileName(raw string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(raw)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevDash = false
			continue
		}
		if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
	}
	slug := strings.Trim(b.String(), "-")
	if len(slug) > maxProfileSlugBytes {
		slug = strings.TrimRight(slug[:maxProfileSlugBytes], "-")
	}
	return slug
}

func (s *PolicyStore) ProfileByID(id string) (ProfileMeta, bool) {
	if s == nil {
		return ProfileMeta{}, false
	}
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ProfileMeta{}, false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, p := range s.state.Profiles {
		if p.ID == cleanID {
			return p, true
		}
	}
	return ProfileMeta{}, false
}

func (s *PolicyStore) allocateGeneratedProfileIDLocked(name string) string {
	base := slugifyProfileName(name)
	if base == "" || base == "default" {
		base = fmt.Sprintf("profile-%d", time.Now().UTC().UnixNano())
	}
	if !hasProfileID(s.state.Profiles, base) {
		return base
	}
	for idx := 2; idx < profileIDLimit; idx++ {
		cand := fmt.Sprintf("%s-%d", base, idx)
		if !hasProfileID(s.state.Profiles, cand) {
			return cand
		}
	}
	return fmt.Sprintf("profile-%d", time.Now().UTC().UnixNano())
}

func (s *PolicyStore) resolveUpsertProfileIDLocked(rawID, name string) (string, error) {
	if strings.TrimSpace(rawID) != "" {
		return validateProfileID(rawID)
	}
	if name == "" {
		return "", errors.New("profile id or name is required")
	}
	return s.allocateGeneratedProfileIDLocked(name), nil
}

func (s *PolicyStore) UpsertProfile(meta ProfileMeta) (ProfileMeta, error) {
	if s == nil {
		return ProfileMeta{}, errors.New("policy store is nil")
	}
	name := strings.TrimSpace(meta.Name)
	s.mu.Lock()
	defer s.mu.Unlock()
	normalizePolicyProfiles(&s.state)

	id, err := s.resolveUpsertProfileIDLocked(meta.ID, name)
	if err != nil {
		return ProfileMeta{}, err
	}
	entry := ProfileMeta{
		ID:                id,
		Name:              normalizeProfileName(id, name),
		EmailHint:         strings.TrimSpace(meta.EmailHint),
		Priority:          meta.Priority,
		CooldownUntilUnix: meta.CooldownUntilUnix,
		CooldownReason:    strings.TrimSpace(meta.CooldownReason),
	}
	profileHome := filepath.Join(s.state.RootPath, "profiles", id, "home")
	if mkErr := os.MkdirAll(profileHome, 0o700); mkErr != nil {
		return ProfileMeta{}, mkErr
	}
	updated := false
	for i := range s.state.Profiles {
		if s.state.Profiles[i].ID != id {
			continue
		}
		if entry.CooldownUntilUnix == 0 && entry.CooldownReason == "" {
			entry.CooldownUntilUnix = s.state.Profiles[i].CooldownUntilUnix
			entry.CooldownReason = s.state.Profiles[i].CooldownReason
		}
		s.state.Profiles[i] = entry
		updated = true
		break
	}
	if !updated {
		s.state.Profiles = append(s.state.Profiles, entry)
	}
	if err := s.saveLocked(); err != nil {
		return ProfileMeta{}, err
	}
	return entry, nil
}

func (s *PolicyStore) DeleteProfile(id string) error {
	if s == nil {
		return errors.New("policy store is nil")
	}
	cleanID, err := validateProfileID(id)
	if err != nil {
		return err
	}
	if cleanID == "default" {
		return errors.New("cannot delete default profile")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	normalizePolicyProfiles(&s.state)

	kept := make([]ProfileMeta, 0, len(s.state.Profiles))
	found := false
	for _, p := range s.state.Profiles {
		if p.ID == cleanID {
			found = true
			continue
		}
		kept = append(kept, p)
	}
	if !found {
		return fmt.Errorf("profile %q not found", cleanID)
	}
	s.state.Profiles = kept
	if s.state.ActiveProfileID == cleanID {
		s.state.ActiveProfileID = "default"
	}
	scrubProfileFromFailoverOrdersLocked(s.state.FailoverOrderByTool, cleanID)
	return s.saveLocked()
}

func scrubProfileFromFailoverOrdersLocked(orders map[string][]string, removedID string) {
	for toolID, list := range orders {
		filtered := make([]string, 0, len(list))
		for _, pid := range list {
			if pid != removedID {
				filtered = append(filtered, pid)
			}
		}
		if len(filtered) == 0 {
			delete(orders, toolID)
			continue
		}
		orders[toolID] = filtered
	}
}

func (s *PolicyStore) SetActiveProfile(id string) error {
	if s == nil {
		return errors.New("policy store is nil")
	}
	cleanID, err := validateProfileID(id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	normalizePolicyProfiles(&s.state)
	if !hasProfileID(s.state.Profiles, cleanID) {
		return fmt.Errorf("profile %q not found", cleanID)
	}
	s.state.ActiveProfileID = cleanID
	return s.saveLocked()
}

func (s *PolicyStore) SetFailoverPolicy(toolID string, autoSwitch bool, order []string, cooldownSec int) error {
	if s == nil {
		return errors.New("policy store is nil")
	}
	cleanTool := strings.ToLower(strings.TrimSpace(toolID))
	if cleanTool == "" {
		return errors.New("tool_id is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	normalizePolicyProfiles(&s.state)

	s.state.AutoSwitchByTool[cleanTool] = autoSwitch
	cleanedOrder := filterKnownProfileOrder(order, s.state.Profiles)
	if len(cleanedOrder) == 0 {
		delete(s.state.FailoverOrderByTool, cleanTool)
	} else {
		s.state.FailoverOrderByTool[cleanTool] = cleanedOrder
	}
	if cooldownSec > 0 {
		s.state.DefaultCooldownSeconds = cooldownSec
	}
	return s.saveLocked()
}

func filterKnownProfileOrder(raw []string, profiles []ProfileMeta) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, entry := range raw {
		pid := strings.TrimSpace(entry)
		if pid == "" || seen[pid] || !hasProfileID(profiles, pid) {
			continue
		}
		seen[pid] = true
		out = append(out, pid)
	}
	return out
}

func (s *PolicyStore) MarkProfileCooldown(profileID string, untilUnix int64, reason string) error {
	if s == nil {
		return errors.New("policy store is nil")
	}
	cleanID := strings.TrimSpace(profileID)
	if cleanID == "" {
		cleanID = "default"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	normalizePolicyProfiles(&s.state)
	for i := range s.state.Profiles {
		if s.state.Profiles[i].ID != cleanID {
			continue
		}
		s.state.Profiles[i].CooldownUntilUnix = untilUnix
		s.state.Profiles[i].CooldownReason = strings.TrimSpace(reason)
		return s.saveLocked()
	}
	return fmt.Errorf("profile %q not found", cleanID)
}

func (s *PolicyStore) SelectNextHealthyProfile(
	toolID, excludeProfileID string,
	nowUnix int64,
	isAuthenticated func(profileID string) bool,
) (ProfileMeta, bool) {
	if s == nil {
		return ProfileMeta{}, false
	}
	cleanTool := strings.ToLower(strings.TrimSpace(toolID))
	excludeID := strings.TrimSpace(excludeProfileID)

	s.mu.RLock()
	profiles := append([]ProfileMeta(nil), s.state.Profiles...)
	order := append([]string(nil), s.state.FailoverOrderByTool[cleanTool]...)
	s.mu.RUnlock()

	candidates := buildOrderedFailoverCandidates(profiles, order)
	for _, cand := range candidates {
		if !isHealthyBackupCandidate(cand, excludeID, nowUnix, isAuthenticated) {
			continue
		}
		return cand, true
	}
	return ProfileMeta{}, false
}

func buildOrderedFailoverCandidates(profiles []ProfileMeta, order []string) []ProfileMeta {
	byID := make(map[string]ProfileMeta, len(profiles))
	for _, p := range profiles {
		byID[p.ID] = p
	}
	ordered := make([]ProfileMeta, 0, len(profiles))
	seen := make(map[string]bool, len(profiles))
	for _, pid := range order {
		if seen[pid] {
			continue
		}
		p, ok := byID[pid]
		if !ok {
			continue
		}
		seen[pid] = true
		ordered = append(ordered, p)
	}
	remaining := make([]ProfileMeta, 0, len(profiles)-len(ordered))
	for _, p := range profiles {
		if !seen[p.ID] {
			remaining = append(remaining, p)
		}
	}
	slices.SortFunc(remaining, func(a, b ProfileMeta) int {
		if c := cmp.Compare(a.Priority, b.Priority); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})
	return append(ordered, remaining...)
}

func isHealthyBackupCandidate(
	cand ProfileMeta,
	excludeID string,
	nowUnix int64,
	isAuthenticated func(profileID string) bool,
) bool {
	if cand.ID == "" || cand.ID == excludeID {
		return false
	}
	if cand.CooldownUntilUnix > nowUnix {
		return false
	}
	if isAuthenticated != nil && !isAuthenticated(cand.ID) {
		return false
	}
	return true
}
