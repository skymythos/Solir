package sandbox

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// AccessMode defines whether an external PathGrant is read-only or read-write.
type AccessMode string

const (
	AccessReadOnly  AccessMode = "read_only"
	AccessReadWrite AccessMode = "read_write"
)

// GrantScope defines how long an elevated grant lives.
type GrantScope string

const (
	ScopeOnce    GrantScope = "once"
	ScopeProject GrantScope = "project"
	ScopeDeny    GrantScope = "deny"
)

// PathGrant authorizes scoped access to a host directory outside <SandboxRoot>.
type PathGrant struct {
	Path      string     `json:"path"`
	Access    AccessMode `json:"access"`
	Scope     GrantScope `json:"scope"`
	ProjectID string     `json:"projectId,omitempty"`
}

// DomainRule authorizes outbound connections to a specific host via NetworkProxy.
type DomainRule struct {
	Host      string     `json:"host"`
	Scope     GrantScope `json:"scope"`
	ProjectID string     `json:"projectId,omitempty"`
}

type DiscoveryAccess struct {
	AllowPathScan  bool  `json:"allowPathScan"`
	AllowAuthCheck bool  `json:"allowAuthCheck"`
	GrantedAtUnix  int64 `json:"grantedAtUnix"`
}

type DiscoveryGrant struct {
	allowPathScan  bool
	allowAuthCheck bool
}

func (g DiscoveryGrant) AllowsPathScan() bool {
	return g.allowPathScan
}

func (g DiscoveryGrant) AllowsAuthCheck() bool {
	return g.allowAuthCheck
}

func (g DiscoveryGrant) Valid() bool {
	return g.allowPathScan || g.allowAuthCheck
}

// ComputerUsePolicy tracks explicit opt-in for embedded cua-driver desktop GUI control.
type ComputerUsePolicy struct {
	Enabled        bool   `json:"enabled"`
	UpdatedAtUnix  int64  `json:"updatedAtUnix"`
	PermissionMode string `json:"permissionMode"`
}

const DefaultProfileCooldownSeconds = 300

type ProfileMeta struct {
	ID                string `json:"id"`
	Name              string `json:"name"`
	EmailHint         string `json:"emailHint,omitempty"`
	Priority          int    `json:"priority"`
	CooldownUntilUnix int64  `json:"cooldownUntilUnix,omitempty"`
	CooldownReason    string `json:"cooldownReason,omitempty"`
}

type PersistedPolicy struct {
	RootPath               string              `json:"rootPath"`
	IsCustomRoot           bool                `json:"isCustomRoot"`
	ActiveProfileID        string              `json:"activeProfileId"`
	Profiles               []ProfileMeta       `json:"profiles,omitempty"`
	AutoSwitchByTool       map[string]bool     `json:"autoSwitchByTool,omitempty"`
	FailoverOrderByTool    map[string][]string `json:"failoverOrderByTool,omitempty"`
	DefaultCooldownSeconds int                 `json:"defaultCooldownSeconds,omitempty"`
	PathGrants             []PathGrant         `json:"pathGrants"`
	DomainRules            []DomainRule        `json:"domainRules"`
	Discovery              DiscoveryAccess     `json:"discovery"`
	ComputerUse            ComputerUsePolicy   `json:"computerUse"`
	SandboxAutoAllow       bool                `json:"sandboxAutoAllow"`
}

// DefaultAllowedDomains lists baseline LLM API & package registry hosts allowed through NetworkProxy.
var DefaultAllowedDomains = []string{
	"api.anthropic.com",
	"api.openai.com",
	"auth.openai.com",
	"chatgpt.com",
	"generativelanguage.googleapis.com",
	"oauth2.googleapis.com",
	"accounts.google.com",
	"aicode.googleapis.com",
	"cloudcode-pa.googleapis.com",
	"daily-cloudcode-pa.googleapis.com",
	"autopush-cloudcode-pa.googleapis.com",
	"www.googleapis.com",
	"play.googleapis.com",
	"api.x.ai",
	"registry.npmjs.org",
	"pypi.org",
	"files.pythonhosted.org",
	"proxy.golang.org",
	"crates.io",
	"github.com",
	"api.github.com",
}

// ProtectedPathSegments are immutable hard-deny patterns that can NEVER be granted.
var ProtectedPathSegments = []string{
	"/.ssh",
	"/.aws",
	"/.kube",
	"/.gnupg",
	"/library/keychains",
	"/desktop",
	"/documents",
	"/downloads",
	"/.env",
	"id_rsa",
	"id_ed25519",
	".pem",
}

// PolicyStore manages durable sandbox root, grants, domain rules, and opt-in DiscoveryAccess.
type PolicyStore struct {
	mu       sync.RWMutex
	metaPath string
	userHome string
	state    PersistedPolicy
}

// OpenPolicyStore loads or initializes `<solirHome>/meta/sandbox.json`.
func OpenPolicyStore(solirHome, userHome string) (*PolicyStore, error) {
	metaDir := filepath.Join(solirHome, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, err
	}
	s := &PolicyStore{
		metaPath: filepath.Join(metaDir, "sandbox.json"),
		userHome: userHome,
		state: PersistedPolicy{
			RootPath:               DefaultSandboxRoot(userHome),
			ActiveProfileID:        "default",
			DefaultCooldownSeconds: DefaultProfileCooldownSeconds,
			ComputerUse:            ComputerUsePolicy{PermissionMode: "standard"},
			SandboxAutoAllow:       true,
		},
	}
	if raw, err := os.ReadFile(s.metaPath); err == nil {
		loaded := PersistedPolicy{SandboxAutoAllow: true}
		if json.Unmarshal(raw, &loaded) == nil && strings.TrimSpace(loaded.RootPath) != "" {
			if strings.TrimSpace(loaded.ComputerUse.PermissionMode) == "" {
				loaded.ComputerUse.PermissionMode = "standard"
			}
			s.state = loaded
		}
	}
	normalizePolicyProfiles(&s.state)
	if _, err := NewLayout(s.state.RootPath); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *PolicyStore) Snapshot() PersistedPolicy {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cloneStateLocked()
}

func (s *PolicyStore) DiscoveryGrant() (DiscoveryGrant, bool) {
	if s == nil {
		return DiscoveryGrant{}, false
	}
	snap := s.Snapshot()
	if !snap.Discovery.AllowPathScan && !snap.Discovery.AllowAuthCheck {
		return DiscoveryGrant{}, false
	}
	return DiscoveryGrant{
		allowPathScan:  snap.Discovery.AllowPathScan,
		allowAuthCheck: snap.Discovery.AllowAuthCheck,
	}, true
}

func (s *PolicyStore) IsPathWithinAllowedScope(targetPath string) bool {
	if s == nil {
		return false
	}
	trimmed := strings.TrimSpace(targetPath)
	if trimmed == "" {
		return false
	}
	clean := filepath.Clean(expandHome(trimmed, s.userHome))
	if err := ValidateGrantPath(clean, s.userHome); err != nil {
		return false
	}
	resolved := resolveWithExistingAncestor(clean)
	snap := s.Snapshot()
	if pathWithinRoot(resolved, resolveWithExistingAncestor(filepath.Clean(snap.RootPath))) {
		return true
	}
	for _, g := range snap.PathGrants {
		if g.Scope == ScopeDeny || strings.TrimSpace(g.Path) == "" {
			continue
		}
		if pathWithinRoot(resolved, resolveWithExistingAncestor(filepath.Clean(g.Path))) {
			return true
		}
	}
	return false
}

func pathWithinRoot(target, root string) bool {
	if root == "" {
		return false
	}
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func (s *PolicyStore) cloneStateLocked() PersistedPolicy {
	cp := s.state
	cp.Profiles = append([]ProfileMeta(nil), s.state.Profiles...)
	cp.PathGrants = append([]PathGrant(nil), s.state.PathGrants...)
	cp.DomainRules = append([]DomainRule(nil), s.state.DomainRules...)
	cp.AutoSwitchByTool = maps.Clone(s.state.AutoSwitchByTool)
	if len(s.state.FailoverOrderByTool) > 0 {
		cp.FailoverOrderByTool = make(map[string][]string, len(s.state.FailoverOrderByTool))
		for toolID, order := range s.state.FailoverOrderByTool {
			cp.FailoverOrderByTool[toolID] = append([]string(nil), order...)
		}
	}
	return cp
}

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
	if len(id) > 64 || sanitizeSegment(id, "") != id {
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
	if len(slug) > 48 {
		slug = strings.TrimRight(slug[:48], "-")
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
	for idx := 2; idx < 10000; idx++ {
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

// Layout returns the active SandboxLayout.
func (s *PolicyStore) Layout() (*SandboxLayout, error) {
	s.mu.RLock()
	root := s.state.RootPath
	s.mu.RUnlock()
	return NewLayout(root)
}

// MoveRoot updates the sandbox root path to a custom location.
func (s *PolicyStore) MoveRoot(newRoot string) (PersistedPolicy, error) {
	expanded := expandHome(newRoot, s.userHome)
	if err := ValidateGrantPath(expanded, s.userHome); err != nil {
		return PersistedPolicy{}, err
	}
	if _, err := NewLayout(expanded); err != nil {
		return PersistedPolicy{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.RootPath = filepath.Clean(expanded)
	s.state.IsCustomRoot = s.state.RootPath != DefaultSandboxRoot(s.userHome)
	if err := s.saveLocked(); err != nil {
		return PersistedPolicy{}, err
	}
	return s.cloneStateLocked(), nil
}

// SetDiscovery updates explicit opt-in host discovery flags.
func (s *PolicyStore) SetDiscovery(allowPath, allowAuth bool) (PersistedPolicy, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Discovery = DiscoveryAccess{
		AllowPathScan:  allowPath,
		AllowAuthCheck: allowAuth,
		GrantedAtUnix:  time.Now().UTC().Unix(),
	}
	if !allowPath && !allowAuth {
		s.state.Discovery.GrantedAtUnix = 0
	}
	if err := s.saveLocked(); err != nil {
		return PersistedPolicy{}, err
	}
	return s.cloneStateLocked(), nil
}

// SetComputerUse updates explicit opt-in embedded cua-driver computer-use access.
func (s *PolicyStore) SetComputerUse(enabled bool) (PersistedPolicy, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	updatedAt := int64(0)
	if enabled {
		updatedAt = time.Now().UTC().Unix()
	}
	s.state.ComputerUse = ComputerUsePolicy{
		Enabled:        enabled,
		UpdatedAtUnix:  updatedAt,
		PermissionMode: "standard",
	}
	if err := s.saveLocked(); err != nil {
		return PersistedPolicy{}, err
	}
	return s.cloneStateLocked(), nil
}

func (s *PolicyStore) SetSandboxAutoAllow(enabled bool) (PersistedPolicy, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.SandboxAutoAllow = enabled
	if err := s.saveLocked(); err != nil {
		return PersistedPolicy{}, err
	}
	return s.cloneStateLocked(), nil
}

// GrantPath validates and persists an external directory grant.
func (s *PolicyStore) GrantPath(grant PathGrant) (PersistedPolicy, error) {
	expanded := filepath.Clean(expandHome(grant.Path, s.userHome))
	if err := ValidateGrantPath(expanded, s.userHome); err != nil {
		return PersistedPolicy{}, err
	}
	grant.Path = expanded
	if grant.Access == "" {
		grant.Access = AccessReadOnly
	}
	if grant.Scope == "" {
		grant.Scope = ScopeProject
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	updated := false
	for i := range s.state.PathGrants {
		if s.state.PathGrants[i].Path == grant.Path && s.state.PathGrants[i].ProjectID == grant.ProjectID {
			s.state.PathGrants[i] = grant
			updated = true
			break
		}
	}
	if !updated {
		s.state.PathGrants = append(s.state.PathGrants, grant)
	}
	if err := s.saveLocked(); err != nil {
		return PersistedPolicy{}, err
	}
	return s.cloneStateLocked(), nil
}

// RevokePath removes a previously granted external path.
func (s *PolicyStore) RevokePath(path, projectID string) (PersistedPolicy, error) {
	clean := filepath.Clean(expandHome(path, s.userHome))
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := make([]PathGrant, 0, len(s.state.PathGrants))
	for _, g := range s.state.PathGrants {
		if g.Path == clean && (projectID == "" || g.ProjectID == projectID) {
			continue
		}
		kept = append(kept, g)
	}
	s.state.PathGrants = kept
	if err := s.saveLocked(); err != nil {
		return PersistedPolicy{}, err
	}
	return s.cloneStateLocked(), nil
}

func (s *PolicyStore) RevokeProject(id string) error {
	if id == "" {
		return errors.New("project ID is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.state
	s.state.PathGrants = slices.DeleteFunc(slices.Clone(prev.PathGrants), func(g PathGrant) bool { return g.ProjectID == id })
	s.state.DomainRules = slices.DeleteFunc(slices.Clone(prev.DomainRules), func(r DomainRule) bool { return r.ProjectID == id })
	if len(prev.PathGrants) == len(s.state.PathGrants) && len(prev.DomainRules) == len(s.state.DomainRules) {
		return nil
	}
	if err := s.saveLocked(); err != nil {
		s.state = prev
		return err
	}
	return nil
}

// AllowDomain adds a persistent or once domain allowlist rule.
func (s *PolicyStore) AllowDomain(rule DomainRule) (PersistedPolicy, error) {
	host := normalizeHost(rule.Host)
	if host == "" {
		return PersistedPolicy{}, errors.New("domain host is required")
	}
	rule.Host = host
	if rule.Scope == "" {
		rule.Scope = ScopeProject
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	updated := false
	for i := range s.state.DomainRules {
		if s.state.DomainRules[i].Host == host && s.state.DomainRules[i].ProjectID == rule.ProjectID {
			s.state.DomainRules[i] = rule
			updated = true
			break
		}
	}
	if !updated {
		s.state.DomainRules = append(s.state.DomainRules, rule)
	}
	if err := s.saveLocked(); err != nil {
		return PersistedPolicy{}, err
	}
	return s.cloneStateLocked(), nil
}

// RemoveDomain deletes a domain allowlist rule.
func (s *PolicyStore) RemoveDomain(host, projectID string) (PersistedPolicy, error) {
	clean := normalizeHost(host)
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := make([]DomainRule, 0, len(s.state.DomainRules))
	for _, r := range s.state.DomainRules {
		if r.Host == clean && (projectID == "" || r.ProjectID == projectID) {
			continue
		}
		kept = append(kept, r)
	}
	s.state.DomainRules = kept
	if err := s.saveLocked(); err != nil {
		return PersistedPolicy{}, err
	}
	return s.cloneStateLocked(), nil
}

// IsDomainAllowed checks built-in default domains and project/global rules.
func (s *PolicyStore) IsDomainAllowed(host, projectID string) bool {
	clean := normalizeHost(host)
	if clean == "" || clean == "127.0.0.1" || clean == "localhost" {
		return true
	}
	for _, d := range DefaultAllowedDomains {
		if matchDomain(clean, d) {
			return true
		}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, r := range s.state.DomainRules {
		if r.Scope == ScopeDeny {
			continue
		}
		if (r.ProjectID == "" || r.ProjectID == projectID) && matchDomain(clean, r.Host) {
			return true
		}
	}
	return false
}

// ValidateGrantPath rejects system roots, user home root, control characters,
// and immutable ProtectedPaths across both lexical paths and symlink-resolved targets.
func ValidateGrantPath(cleanPath, userHome string) error {
	if strings.ContainsAny(cleanPath, "\x00\r\n") {
		return errors.New("path cannot contain control characters")
	}
	trimmed := strings.TrimSpace(cleanPath)
	if trimmed == "" {
		return errors.New("path cannot be empty")
	}
	clean := filepath.Clean(trimmed)
	if clean == "" || clean == "." {
		return errors.New("path cannot be empty")
	}
	if err := validateResolvedPath(clean, userHome); err != nil {
		return err
	}
	resolved := resolveWithExistingAncestor(clean)
	if resolved != clean {
		if err := validateResolvedPath(resolved, userHome); err != nil {
			return err
		}
	}
	return nil
}

func validateResolvedPath(clean, userHome string) error {
	if isProtectedSystemRoot(clean) {
		return fmt.Errorf("protected system path cannot be granted: %s", clean)
	}
	if userHome != "" {
		cleanHome := filepath.Clean(userHome)
		resolvedHome := resolveWithExistingAncestor(cleanHome)
		if clean == cleanHome || clean == resolvedHome {
			return errors.New("cannot grant the entire user home directory")
		}
	}
	lower := strings.ToLower(filepath.ToSlash(clean))
	for _, seg := range ProtectedPathSegments {
		if strings.Contains(lower, seg) {
			return fmt.Errorf("protected path cannot be granted (matched %s)", seg)
		}
	}
	return nil
}

func resolveWithExistingAncestor(clean string) string {
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		return filepath.Clean(resolved)
	}
	var tail []string
	cur := clean
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			return clean
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			parts := make([]string, 0, len(tail)+1)
			parts = append(parts, resolved)
			for _, t := range slices.Backward(tail) {
				parts = append(parts, t)
			}
			return filepath.Clean(filepath.Join(parts...))
		}
	}
}

func isProtectedSystemRoot(clean string) bool {
	if slices.Contains([]string{"/", "/System", "/Library", "/etc", "/private/etc", "/bin", "/sbin", "/usr", "/var"}, clean) {
		return true
	}
	for _, prefix := range []string{"/System/", "/etc/", "/private/etc/"} {
		if strings.HasPrefix(clean, prefix) {
			return true
		}
	}
	return false
}

// ProtectedPathsForHome returns concrete protected paths under userHome for UI display & Seatbelt rules.
func ProtectedPathsForHome(userHome string) []string {
	if strings.TrimSpace(userHome) == "" {
		return nil
	}
	rels := []string{".ssh", ".aws", ".kube", ".gnupg", "Desktop", "Documents", "Downloads", "Library/Keychains"}
	out := make([]string, 0, len(rels))
	for _, r := range rels {
		out = append(out, filepath.Join(userHome, r))
	}
	return out
}

func (s *PolicyStore) saveLocked() error {
	raw, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.metaPath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.metaPath)
}

func expandHome(p, userHome string) string {
	trimmed := strings.TrimSpace(p)
	if strings.HasPrefix(trimmed, "~/") && userHome != "" {
		return filepath.Join(userHome, trimmed[2:])
	}
	return trimmed
}

func normalizeHost(raw string) string {
	h := strings.ToLower(strings.TrimSpace(raw))
	if strings.HasPrefix(h, "[") {
		if end := strings.Index(h, "]"); end > 1 {
			h = h[1:end]
		}
	}
	if strings.Count(h, ":") == 1 {
		if idx := strings.LastIndex(h, ":"); idx > 0 {
			h = h[:idx]
		}
	}
	return strings.TrimSuffix(h, ".")
}

func matchDomain(host, pattern string) bool {
	if host == pattern {
		return true
	}
	return strings.HasSuffix(host, "."+pattern)
}
