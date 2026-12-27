package clef

import (
	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"maps"
	"path/filepath"
	"regexp"
	"strings"
)

const initialMountedEnvCapacity = 2

var mergeTiming = regexp.MustCompile(`(?i)\b(before|after) merging([.!?,]|$)`)

var mergeAction = regexp.MustCompile(`(?i)\bmerg(e|es|ing)\b`)

func (g *Gateway) needsTurnApproval(prompt string) bool {
	mode := g.currentPermissionMode()
	if mode == clefpb.PermissionMode_PERMISSION_MODE_STRICT {
		return true
	}
	lower := strings.ToLower(prompt)
	if mergeAction.MatchString(mergeTiming.ReplaceAllString(lower, "")) {
		return true
	}
	for _, kw := range []string{"deploy", "push", "delete", "rm -rf", "migrate", "release", "publish", "drop"} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

func riskLevelForPrompt(prompt string) clefpb.RiskLevel {
	lower := strings.ToLower(prompt)
	for _, kw := range []string{"rm -rf", "drop", "delete", "publish", "deploy", "secret", "key"} {
		if strings.Contains(lower, kw) {
			return clefpb.RiskLevel_RISK_LEVEL_CRITICAL
		}
	}
	return clefpb.RiskLevel_RISK_LEVEL_HIGH
}

func (g *Gateway) currentPermissionMode() clefpb.PermissionMode {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	return g.permissionMode
}

func fallbackStr(v, def string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}

func (g *Gateway) resolveMountedRunContext(
	rawSkills, rawMCPs []string,
	baseMCPs map[string]any,
) (string, map[string]any, map[string]string, []sandbox.PathGrant) {
	skills := dedupeNonEmptyStrings(rawSkills)
	mcps := dedupeNonEmptyStrings(rawMCPs)
	envAdd := make(map[string]string, initialMountedEnvCapacity)
	var mcpMap map[string]any
	if len(baseMCPs) > 0 {
		mcpMap = make(map[string]any, len(baseMCPs)+len(mcps))
		maps.Copy(mcpMap, baseMCPs)
	}
	var promptParts []string
	var grants []sandbox.PathGrant
	if len(skills) > 0 {
		envAdd["SOLIR_MOUNTED_SKILLS"] = strings.Join(skills, ",")
		part, skillGrants := g.buildMountedSkillsPromptAndGrants(skills)
		promptParts = append(promptParts, part)
		grants = append(grants, skillGrants...)
	}
	if len(mcps) > 0 {
		envAdd["SOLIR_MOUNTED_MCPS"] = strings.Join(mcps, ",")
		var mcpGrants []sandbox.PathGrant
		mcpMap, mcpGrants = g.mergeExplicitMountedMCPConfigs(mcps, mcpMap)
		grants = append(grants, mcpGrants...)
	}
	return strings.Join(promptParts, "\n"), mcpMap, envAdd, grants
}

func (g *Gateway) buildMountedSkillsPromptAndGrants(skills []string) (string, []sandbox.PathGrant) {
	var sb strings.Builder
	sb.WriteString("Active mounted skills: " + strings.Join(skills, ", "))
	hasBuiltinA2UI := false
	for _, name := range skills {
		if strings.EqualFold(strings.TrimSpace(name), a2ui.SkillName) {
			hasBuiltinA2UI = true
			break
		}
	}
	var grants []sandbox.PathGrant
	if grant, ok := g.cfg.Policy.DiscoveryGrant(); ok && grant.AllowsPathScan() && g.cfg.UserHome != "" {
		mounts := localenv.ResolveExplicitSkills(g.cfg.UserHome, skills)
		for _, m := range mounts {
			appendMountedSkillSection(&sb, m)
			if err := sandbox.ValidateGrantPath(m.DirPath, g.cfg.UserHome); err == nil {
				grants = append(grants, sandbox.PathGrant{
					Path:   m.DirPath,
					Access: sandbox.AccessReadOnly,
					Scope:  sandbox.ScopeOnce,
				})
			}
		}
	}
	if hasBuiltinA2UI {
		sb.WriteString("\n\n" + a2ui.SkillPrompt())
	}
	return sb.String(), grants
}

func appendMountedSkillSection(sb *strings.Builder, m localenv.ExplicitSkillMount) {
	if m.Description != "" {
		sb.WriteString("\n- " + m.Name + ": " + m.Description)
	}
	if m.Body != "" {
		sb.WriteString("\n\n[Mounted Skill: " + m.Name + " (" + filepath.Join(m.DirPath, "SKILL.md") + ")]\n" + m.Body)
	}
}

func (g *Gateway) mergeExplicitMountedMCPConfigs(
	mcps []string,
	dst map[string]any,
) (map[string]any, []sandbox.PathGrant) {
	if g.cfg.UserHome == "" {
		return dst, nil
	}
	if grant, ok := g.cfg.Policy.DiscoveryGrant(); !ok || !grant.AllowsPathScan() {
		return dst, nil
	}
	resolved := localenv.ResolveExplicitMCPServers(g.cfg.UserHome, mcps)
	var grants []sandbox.PathGrant
	for _, m := range resolved {
		if dst == nil {
			dst = make(map[string]any, len(resolved))
		}
		if _, exists := dst[m.Name]; exists {
			continue
		}
		entry := map[string]any{}
		if m.Command != "" {
			entry["command"] = m.Command
			entry["args"] = m.Args
			if dirGrant, ok := g.validatedMCPBinaryDirGrant(m.Command); ok {
				grants = append(grants, dirGrant)
			} else if filepath.IsAbs(m.Command) {
				continue
			}
		}
		if m.URL != "" {
			entry["url"] = m.URL
		}
		dst[m.Name] = entry
	}
	return dst, grants
}

func (g *Gateway) validatedMCPBinaryDirGrant(cmdPath string) (sandbox.PathGrant, bool) {
	cleanCmd := strings.TrimSpace(cmdPath)
	if cleanCmd == "" || !filepath.IsAbs(cleanCmd) {
		return sandbox.PathGrant{}, false
	}
	dir := filepath.Clean(filepath.Dir(cleanCmd))
	if dir == "" || dir == "." || dir == "/" {
		return sandbox.PathGrant{}, false
	}
	if err := sandbox.ValidateGrantPath(dir, g.cfg.UserHome); err != nil {
		return sandbox.PathGrant{}, false
	}
	return sandbox.PathGrant{
		Path:   dir,
		Access: sandbox.AccessReadOnly,
		Scope:  sandbox.ScopeOnce,
	}, true
}

func (g *Gateway) effectivePermissionMode(sessionID string) clefpb.PermissionMode {
	if sess := g.sessionSnapshot(sessionID); sess != nil {
		if mode := sess.GetPermissionMode(); mode != clefpb.PermissionMode_PERMISSION_MODE_UNSPECIFIED {
			return mode
		}
	}
	return g.currentPermissionMode()
}
func (g *Gateway) sessionNeedsApproval(prompt, sessionID string) bool {
	return g.effectivePermissionMode(sessionID) == clefpb.PermissionMode_PERMISSION_MODE_STRICT || g.needsTurnApproval(prompt)
}
