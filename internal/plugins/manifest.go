package plugins

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func recordToPB(rec installedRecord) *clefpb.PluginEntry {
	return &clefpb.PluginEntry{
		Id:                    rec.Manifest.ID,
		Name:                  rec.Manifest.Name,
		Version:               rec.Manifest.Version,
		Description:           rec.Manifest.Description,
		Author:                rec.Manifest.Author,
		Installed:             true,
		Enabled:               rec.Enabled,
		SignatureVerified:     rec.SignatureVerified,
		SignatureScheme:       rec.SignatureScheme,
		PermissionFingerprint: rec.PermissionFingerprint,
		Capabilities:          slices.Clone(rec.Manifest.Capabilities),
		PendingUpdateVersion:  rec.PendingUpdateVersion,
		PendingCapabilities:   slices.Clone(rec.PendingCapabilities),
		UpdateGrowsAccess:     rec.UpdateGrowsAccess,
		WorkerEntrypoint:      rec.Manifest.WorkerEntrypoint,
		Panels:                panelsToPB(rec.Manifest.Panels),
		Viewers:               viewersToPB(rec.Manifest.Viewers, rec),
		InstalledAt:           rec.InstalledAt,
		SourceManifestSha256:  rec.SourceManifestSHA256,
		ConfigSchema:          configSchemaToPB(rec.Manifest.ConfigSchema),
		ConfigValues:          mergedConfigValues(rec.Manifest.ConfigSchema, rec.ConfigValues),
	}
}

func catalogEntryToPB(manifest PluginManifest, manifestSHA string) *clefpb.PluginEntry {
	return &clefpb.PluginEntry{
		Id:                    manifest.ID,
		Name:                  manifest.Name,
		Version:               manifest.Version,
		Description:           manifest.Description,
		Author:                manifest.Author,
		Installed:             false,
		Enabled:               false,
		SignatureVerified:     true,
		SignatureScheme:       SignatureSchemeHybrid,
		PermissionFingerprint: auth.CanonicalPermissionFingerprint(manifest.Capabilities),
		Capabilities:          slices.Clone(manifest.Capabilities),
		WorkerEntrypoint:      manifest.WorkerEntrypoint,
		Panels:                panelsToPB(manifest.Panels),
		Viewers:               viewersToPB(manifest.Viewers, installedRecord{}),
		SourceManifestSha256:  manifestSHA,
		ConfigSchema:          configSchemaToPB(manifest.ConfigSchema),
		ConfigValues:          defaultConfigValues(manifest.ConfigSchema),
	}
}

func configSchemaToPB(schema []PluginConfigFieldSpec) []*clefpb.PluginConfigFieldSpec {
	if len(schema) == 0 {
		return nil
	}
	out := make([]*clefpb.PluginConfigFieldSpec, 0, len(schema))
	for _, f := range schema {
		out = append(out, &clefpb.PluginConfigFieldSpec{
			Key:            f.Key,
			LabelKey:       f.LabelKey,
			DescriptionKey: f.DescriptionKey,
			Kind:           f.Kind,
			KeychainRef:    f.KeychainRef,
			Required:       f.Required,
			DefaultValue:   f.DefaultValue,
			Placeholder:    f.Placeholder,
			Options:        slices.Clone(f.Options),
		})
	}
	return out
}

func defaultConfigValues(schema []PluginConfigFieldSpec) map[string]string {
	if len(schema) == 0 {
		return nil
	}
	out := make(map[string]string)
	for _, f := range schema {
		if f.Kind == "secret" || f.DefaultValue == "" {
			continue
		}
		out[f.Key] = f.DefaultValue
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func mergedConfigValues(schema []PluginConfigFieldSpec, stored map[string]string) map[string]string {
	out := defaultConfigValues(schema)
	if len(stored) == 0 {
		return out
	}
	if out == nil {
		out = make(map[string]string, len(stored))
	}
	maps.Copy(out, stored)
	return out
}

func retainAllowedConfigValues(schema []PluginConfigFieldSpec, prev map[string]string) map[string]string {
	out := defaultConfigValues(schema)
	if len(prev) == 0 || len(schema) == 0 {
		return out
	}
	byKey := indexConfigSchema(schema)
	if out == nil {
		out = make(map[string]string)
	}
	for k, v := range prev {
		field, ok := byKey[k]
		if !ok || field.Kind == "secret" {
			continue
		}
		out[k] = v
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func mergeAndValidatePluginConfig(schema []PluginConfigFieldSpec, prev, incoming map[string]string) (map[string]string, error) {
	byKey := indexConfigSchema(schema)
	next := retainAllowedConfigValues(schema, prev)
	if next == nil {
		next = make(map[string]string)
	}
	for rawKey, rawVal := range incoming {
		key := strings.TrimSpace(rawKey)
		field, ok := byKey[key]
		if !ok {
			return nil, fmt.Errorf("unknown plugin config field %q", rawKey)
		}
		if field.Kind == "secret" {
			return nil, fmt.Errorf("secret config field %q must be stored in OS Keychain", key)
		}
		val := strings.TrimSpace(rawVal)
		if val == "" {
			delete(next, key)
			continue
		}
		next[key] = val
	}
	if len(next) == 0 {
		return nil, nil
	}
	return next, nil
}

func indexConfigSchema(schema []PluginConfigFieldSpec) map[string]PluginConfigFieldSpec {
	out := make(map[string]PluginConfigFieldSpec, len(schema))
	for _, f := range schema {
		out[f.Key] = f
	}
	return out
}

func panelsToPB(panels []PluginPanelSpec) []*clefpb.PluginPanelDescriptor {
	if len(panels) == 0 {
		return nil
	}
	out := make([]*clefpb.PluginPanelDescriptor, 0, len(panels))
	for _, p := range panels {
		out = append(out, &clefpb.PluginPanelDescriptor{
			Id:              p.ID,
			Title:           p.Title,
			Slot:            p.Slot,
			Summary:         p.Summary,
			A2UiSurfaceJson: p.A2UISurfaceJSON,
			Actions:         slices.Clone(p.Actions),
		})
	}
	return out
}

func cloneRecord(rec installedRecord) installedRecord {
	rec.Manifest = cloneManifest(rec.Manifest)
	rec.PendingCapabilities = slices.Clone(rec.PendingCapabilities)
	rec.ConfigValues = maps.Clone(rec.ConfigValues)
	return rec
}

func cloneManifest(m PluginManifest) PluginManifest {
	m.Capabilities = slices.Clone(m.Capabilities)
	m.Viewers = slices.Clone(m.Viewers)
	for i, v := range m.Viewers {
		m.Viewers[i].Extensions = slices.Clone(v.Extensions)
	}
	if len(m.ConfigSchema) > 0 {
		schema := make([]PluginConfigFieldSpec, len(m.ConfigSchema))
		for i, f := range m.ConfigSchema {
			f.Options = slices.Clone(f.Options)
			schema[i] = f
		}
		m.ConfigSchema = schema
	}
	if len(m.Panels) == 0 {
		m.Panels = nil
		return m
	}
	panels := make([]PluginPanelSpec, len(m.Panels))
	for i, p := range m.Panels {
		p.Actions = slices.Clone(p.Actions)
		panels[i] = p
	}
	m.Panels = panels
	return m
}
