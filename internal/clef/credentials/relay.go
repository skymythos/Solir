package credentials

import (
	"log/slog"
	"maps"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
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

func AddEnvironment(env, secrets map[string]string) {
	for k, v := range secrets {
		if !isNonEnvSecretKey(k) {
			env[k] = v
		}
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

func (r *RuntimeSecretStore) AttachRelay(relay *sandbox.ToolRelay, sessionID string, envOverlay map[string]string) bool {
	if relay == nil || envOverlay == nil || strings.TrimSpace(sessionID) == "" {
		return false
	}
	secrets := r.Snapshot()
	keys := slices.Sorted(maps.Keys(secrets))
	issued := false
	for _, k := range keys {
		alias, targetURL, headerName, ok := parseRelayConfiguredSecret(k, secrets)
		if !ok {
			continue
		}
		lease, err := relay.IssueGrant(sandbox.RelayGrantSpec{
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

	if issued || relay.HasSessionGrants(sessionID) {
		envOverlay["SOLIR_TOOL_RELAY_URL"] = relay.Endpoint()
	}
	return issued
}
