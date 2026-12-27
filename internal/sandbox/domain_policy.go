package sandbox

import (
	"errors"
	"strings"
)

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
