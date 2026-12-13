package sandbox

import (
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

// PersistedPolicy stores durable sandbox preferences under `<SolirHome>/meta/sandbox.json`.
type PersistedPolicy struct {
	RootPath         string            `json:"rootPath"`
	IsCustomRoot     bool              `json:"isCustomRoot"`
	ActiveProfileID  string            `json:"activeProfileId"`
	PathGrants       []PathGrant       `json:"pathGrants"`
	DomainRules      []DomainRule      `json:"domainRules"`
	Discovery        DiscoveryAccess   `json:"discovery"`
	ComputerUse      ComputerUsePolicy `json:"computerUse"`
	SandboxAutoAllow bool              `json:"sandboxAutoAllow"`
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
			RootPath:         DefaultSandboxRoot(userHome),
			ActiveProfileID:  "default",
			ComputerUse:      ComputerUsePolicy{PermissionMode: "standard"},
			SandboxAutoAllow: true,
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
	cp.PathGrants = append([]PathGrant(nil), s.state.PathGrants...)
	cp.DomainRules = append([]DomainRule(nil), s.state.DomainRules...)
	return cp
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

func (s *PolicyStore) HasExplicitLoopbackGrant(rawHost, projectID string) bool {
	if s == nil {
		return false
	}
	clean := normalizeHost(rawHost)
	if !isExplicitLoopbackHost(clean) {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, r := range s.state.DomainRules {
		if r.Scope == ScopeDeny {
			continue
		}
		if (r.ProjectID == "" || r.ProjectID == projectID) && normalizeHost(r.Host) == clean {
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
