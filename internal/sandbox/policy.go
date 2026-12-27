package sandbox

import (
	"encoding/json"
	"errors"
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
