package clef

import (
	"fmt"
	"log/slog"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/a2ui"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
	"google.golang.org/protobuf/proto"
)

const (
	initialMountedEnvCapacity = 2
	relayURLFields            = 2
	relayHeaderFields         = 3
)

func isNonEnvSecretKey(k string) bool {
	return strings.HasPrefix(k, MaasSecretKeyPrefix) ||
		strings.HasPrefix(k, RelaySecretKeyPrefix) ||
		strings.HasPrefix(k, RelayTargetURLKeyPrefix) ||
		strings.HasPrefix(k, connector.SecretKeyPrefix)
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

func buildToolEnvOverlay(
	prepEnv map[string]string,
	ep ComputerUseEndpoint,
	secrets map[string]string,
	mountedEnv map[string]string,
) map[string]string {
	envOverlay := make(map[string]string, len(prepEnv)+len(secrets)+len(mountedEnv)+4)
	maps.Copy(envOverlay, prepEnv)
	if ep.Active {
		envOverlay["CUA_DRIVER_EMBEDDED"] = "1"
		if ep.HostBundleID != "" {
			envOverlay["CUA_DRIVER_HOST_BUNDLE_ID"] = ep.HostBundleID
		}
	}
	for k, v := range secrets {
		if isNonEnvSecretKey(k) {
			continue
		}
		envOverlay[k] = v
	}
	maps.Copy(envOverlay, mountedEnv)
	return envOverlay
}

func (g *Gateway) revokeSessionRelayGrants(sid string) {
	if g.relay == nil || strings.TrimSpace(sid) == "" {
		return
	}
	revoked := g.relay.RevokeSession(sid)
	if revoked > 0 {
		slog.Info("revoked session tool relay grants", "sessionId", sid, "count", revoked)
		g.refreshScrubberSecrets()
	}
}

func parseRelayConfiguredSecret(key string, secrets map[string]string) (alias, targetURL, headerName string, ok bool) {
	if !strings.HasPrefix(key, RelaySecretKeyPrefix) {
		return "", "", "", false
	}
	raw := strings.TrimSpace(strings.TrimPrefix(key, RelaySecretKeyPrefix))
	if raw == "" {
		return "", "", "", false
	}
	parts := strings.Split(raw, "|")
	alias = strings.TrimSpace(parts[0])
	if alias == "" {
		return "", "", "", false
	}
	if len(parts) >= relayURLFields {
		targetURL = strings.TrimSpace(parts[1])
	}
	if len(parts) >= relayHeaderFields {
		headerName = strings.TrimSpace(parts[2])
	}
	if targetURL == "" {
		targetURL = strings.TrimSpace(secrets[RelayTargetURLKeyPrefix+alias])
	}
	if targetURL == "" {
		return "", "", "", false
	}
	return alias, targetURL, headerName, true
}

func sanitizeRelayEnvAlias(alias string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(strings.TrimSpace(alias)) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	return strings.Trim(b.String(), "_")
}

func (g *Gateway) attachToolRelayEnv(sessionID string, envOverlay map[string]string) {
	if g.relay == nil || envOverlay == nil || strings.TrimSpace(sessionID) == "" {
		return
	}
	secrets := g.RuntimeSecrets()
	keys := make([]string, 0, len(secrets))
	for k := range secrets {
		keys = append(keys, k)
	}
	slices.Sort(keys)

	issued := false
	for _, k := range keys {
		alias, targetURL, headerName, ok := parseRelayConfiguredSecret(k, secrets)
		if !ok {
			continue
		}
		lease, err := g.relay.IssueGrant(sandbox.RelayGrantSpec{
			SessionID:         sessionID,
			TargetBaseURL:     targetURL,
			SecretHeaderName:  headerName,
			SecretValuePrefix: "Bearer ",
			SecretKeyRef:      k,
		})
		if err != nil {
			slog.Debug("tool relay grant skipped", "sessionId", sessionID, "secretRef", k, "err", err)
			continue
		}
		if envAlias := sanitizeRelayEnvAlias(alias); envAlias != "" {
			envOverlay["SOLIR_TOOL_RELAY_GRANT_"+envAlias] = lease.GrantID
			envOverlay["SOLIR_TOOL_RELAY_LEASE_"+envAlias] = lease.LeaseSecret
		}
		issued = true
	}
	if issued {
		g.refreshScrubberSecrets()
	}
	if issued || g.relay.HasSessionGrants(sessionID) {
		envOverlay["SOLIR_TOOL_RELAY_URL"] = g.relay.Endpoint()
	}
}

func applyMaasRunBinding(spec isolation.MaaSBindingSpec, env map[string]string, args *[]string) ([]string, error) {
	if spec.Mode == "maas" && spec.RootURL == "" {
		return nil, fmt.Errorf("provider %s is unavailable, check Settings > Models", spec.ProviderID)
	}
	if spec.Mode == "maas" && strings.TrimSpace(spec.APIKey) == "" {
		return nil, fmt.Errorf("missing API key for %s, configure the provider in Settings > Models", spec.ProviderID)
	}
	binding, err := isolation.PrepareCLIMaaSBinding(spec)
	if err != nil || binding == nil {
		return nil, err
	}
	for _, k := range binding.EnvUnset {
		delete(env, k)
	}
	maps.Copy(env, binding.EnvOverlay)
	*args = append(append([]string(nil), binding.CLIArgs...), *args...)
	return binding.EnvUnset, nil
}

func (g *Gateway) buildMaasBindingSpec(sandboxRoot, cliID, selectedModel string) isolation.MaaSBindingSpec {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	cfg := g.maasRouting[cliID]
	if cfg.Mode != "maas" {
		return isolation.MaaSBindingSpec{CLI: cliID, Mode: "native"}
	}
	prov := g.maasProviders[cfg.ProviderID]
	if prov == nil || !prov.Enabled {
		if cliID == "dsh" {
			return isolation.MaaSBindingSpec{CLI: cliID, Mode: "maas", ProviderID: cfg.ProviderID}
		}
		return isolation.MaaSBindingSpec{CLI: cliID, Mode: "native"}
	}
	available := prov.Models
	modelID := fallbackStr(selectedModel, cfg.DefaultModel)
	if cliID == "dsh" {
		available, modelID = dshRoutedModels(prov, cfg.DefaultModel)
		if selectedModel != "" && !strings.EqualFold(selectedModel, "auto") {
			modelID = selectedModel
		}
	}
	models := make([]isolation.MaaSModelSpec, 0, len(available))
	for _, m := range available {
		models = append(models, isolation.MaaSModelSpec{
			ID: m.ID, ContextWindow: m.ContextWindow, MaxOutputTokens: m.MaxOutputTokens,
			Reasoning: m.Reasoning, Vision: m.Vision,
		})
	}
	return isolation.MaaSBindingSpec{
		SandboxRoot: sandboxRoot, CLI: cliID, Mode: "maas",
		ProviderID: prov.ID, ProviderName: prov.Name,
		RootURL: prov.RootURL, V1URL: prov.V1URL, APIKey: g.resolveMaasAPIKey(prov.ID),
		SelectedModel: modelID, Models: models,
	}
}

func (g *Gateway) resolveToolBinary(toolID string) string {
	return g.resolveToolEntry(toolID).BinaryPath
}

func (g *Gateway) resolveToolEntry(toolID string) tools.ToolEntry {
	if g.cfg.Tools == nil {
		return tools.ToolEntry{ID: toolID, BinaryPath: tools.ExplicitEnvToolPath(toolID, g.cfg.UserHome)}
	}
	for _, entry := range g.cfg.Tools.List().Tools {
		if entry.ID == toolID && entry.Installed {
			return entry
		}
	}
	return tools.ToolEntry{}
}

func (g *Gateway) syncSessionRuntimeSelection(sid, toolID, model, effort string) {
	g.stateMu.Lock()
	current := g.sessionsMeta[sid]
	if current == nil {
		g.stateMu.Unlock()
		return
	}
	toolID = fallbackStr(toolID, current.GetToolId())
	if toolID == current.GetToolId() && model == current.GetModel() && effort == current.GetEffort() {
		g.stateMu.Unlock()
		return
	}
	updated := proto.CloneOf(current)
	updated.ToolId, updated.Model, updated.Effort = toolID, model, effort
	updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[sid] = updated
	g.stateMu.Unlock()

	g.savePersistedState()
}
