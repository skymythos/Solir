package clef

import (
	"fmt"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
	"google.golang.org/protobuf/proto"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"time"
)

const (
	relayURLFields    = 2
	relayHeaderFields = 3
)

func isNonEnvSecretKey(k string) bool {
	return strings.HasPrefix(k, MaasSecretKeyPrefix) ||
		strings.HasPrefix(k, RelaySecretKeyPrefix) ||
		strings.HasPrefix(k, RelayTargetURLKeyPrefix) ||
		strings.HasPrefix(k, connector.SecretKeyPrefix)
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
