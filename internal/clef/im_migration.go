package clef

import (
	"log/slog"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func (g *Gateway) migrateLegacyIMChannels() {
	if g.pluginsReg == nil {
		return
	}
	g.stateMu.Lock()
	legacy := g.legacyIMChannels
	g.legacyIMChannels = nil
	g.stateMu.Unlock()
	if len(legacy) == 0 {
		return
	}
	for _, ch := range legacy {
		g.migrateOneLegacyIMChannel(ch)
	}
	g.savePersistedState()
}

func (g *Gateway) migrateOneLegacyIMChannel(ch legacyIMChannelRecord) {
	pluginID, idKey, secretRef, ok := legacyPluginMapping(ch.Provider)
	if !ok {
		return
	}
	existing := findPluginEntryByID(g.pluginsReg.List(), pluginID)
	if existing == nil {
		return
	}
	wasInstalled := existing.GetInstalled()
	if !wasInstalled {
		if _, err := g.pluginsReg.Install(&clefpb.PluginInstallRequest{
			PluginId:           pluginID,
			ConsentFingerprint: existing.GetPermissionFingerprint(),
		}); err != nil {
			slog.Debug("migrate legacy im install failed", "pluginId", pluginID, "err", err)
			return
		}
	}
	if !wasInstalled || !hasConfiguredLegacyIMField(existing.GetConfigValues(), idKey) {
		cfg := buildMigratedPluginConfig(ch, idKey)
		if _, err := g.pluginsReg.Configure(pluginID, cfg); err != nil {
			slog.Debug("migrate legacy im configure failed", "pluginId", pluginID, "err", err)
		}
		if _, err := g.pluginsReg.Toggle(pluginID, ch.Enabled); err != nil {
			slog.Debug("migrate legacy im toggle failed", "pluginId", pluginID, "err", err)
		}
	}
	g.migrateLegacyIMSecret(secretRef, ch.CredentialKeyRef)
}

func (g *Gateway) migrateLegacyIMSecret(targetRef, legacyRef string) {
	cleanLegacy := strings.TrimSpace(legacyRef)
	if targetRef == "" || cleanLegacy == "" {
		return
	}
	sec, found := g.secrets.Get(cleanLegacy)
	if !found || strings.TrimSpace(sec) == "" {
		return
	}
	if _, hasTarget := g.secrets.Get(targetRef); !hasTarget {
		g.PersistHostSecrets(map[string]string{targetRef: sec}, nil)
	}
}

func hasConfiguredLegacyIMField(vals map[string]string, idKey string) bool {
	if idKey != "" && strings.TrimSpace(vals[idKey]) != "" {
		return true
	}
	return strings.TrimSpace(vals["default_chat_id"]) != ""
}

func legacyPluginMapping(provider string) (pluginID, idKey, secretRef string, ok bool) {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "feishu":
		return "solir.feishu", "app_id", "solir.plugin.feishu.app_secret", true
	case "slack":
		return "solir.slack", "", "solir.plugin.slack.bot_token", true
	case "dingtalk":
		return "solir.dingtalk", "client_id", "solir.plugin.dingtalk.client_secret", true
	default:
		return "", "", "", false
	}
}

func buildMigratedPluginConfig(ch legacyIMChannelRecord, idKey string) map[string]string {
	cfg := make(map[string]string)
	if idKey != "" && strings.TrimSpace(ch.AppID) != "" {
		cfg[idKey] = strings.TrimSpace(ch.AppID)
	}
	if strings.TrimSpace(ch.DefaultChatID) != "" {
		cfg["default_chat_id"] = strings.TrimSpace(ch.DefaultChatID)
	}
	if ch.AllowNonRedlineApproval {
		cfg["allow_non_redline_approval"] = "true"
	}
	return cfg
}

func findPluginEntryByID(entries []*clefpb.PluginEntry, id string) *clefpb.PluginEntry {
	for _, entry := range entries {
		if entry != nil && entry.GetId() == id {
			return entry
		}
	}
	return nil
}
