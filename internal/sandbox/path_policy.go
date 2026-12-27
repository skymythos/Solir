package sandbox

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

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
	resolved := ResolveWithExistingAncestor(clean)
	snap := s.Snapshot()
	if pathWithinRoot(resolved, ResolveWithExistingAncestor(filepath.Clean(snap.RootPath))) {
		return true
	}
	for _, g := range snap.PathGrants {
		if g.Scope == ScopeDeny || strings.TrimSpace(g.Path) == "" {
			continue
		}
		if pathWithinRoot(resolved, ResolveWithExistingAncestor(filepath.Clean(g.Path))) {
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
	return err == nil && (rel == "." || strictChildRelative(rel))
}

func strictChildRelative(rel string) bool {
	return rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func IsStrictChildPath(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	return err == nil && strictChildRelative(rel)
}

func CheckChildPath(base, target string) error {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return err
	}
	if !strictChildRelative(rel) {
		return errors.New("path is not a strict descendant")
	}
	cur := base
	for part := range strings.SplitSeq(rel, string(filepath.Separator)) {
		cur = filepath.Join(cur, part)
		info, err := os.Lstat(cur)
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return errors.New("symlink rejected")
		}
	}
	return nil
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
	resolved := ResolveWithExistingAncestor(clean)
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
		resolvedHome := ResolveWithExistingAncestor(cleanHome)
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

func ResolveWithExistingAncestor(clean string) string {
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

func expandHome(p, userHome string) string {
	trimmed := strings.TrimSpace(p)
	if strings.HasPrefix(trimmed, "~/") && userHome != "" {
		return filepath.Join(userHome, trimmed[2:])
	}
	return trimmed
}
