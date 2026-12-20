// Package i18n embeds the single-source Solir Enterprise IM translation catalogs
// directly from packages/i18n/locales/*/im.json with zero file duplication.
package i18n

import (
	"embed"
	"encoding/json"
	"strings"
	"sync"
)

//go:embed locales/*/im.json
var imLocalesFS embed.FS

const (
	LocaleEnUS = "en-US"
	LocaleZhCN = "zh-CN"
)

var (
	loadOnce sync.Once
	catalogs map[string]map[string]string
)

func loadCatalogs() {
	catalogs = map[string]map[string]string{
		LocaleEnUS: {},
		LocaleZhCN: {},
	}
	for _, loc := range []string{LocaleEnUS, LocaleZhCN} {
		raw, err := imLocalesFS.ReadFile("locales/" + loc + "/im.json")
		if err != nil {
			continue
		}
		var parsed map[string]string
		if err := json.Unmarshal(raw, &parsed); err == nil {
			catalogs[loc] = parsed
		}
	}
}

// NormalizeLocale maps any BCP-47 locale tag to a supported Solir locale,
// defaulting to en-US.
func NormalizeLocale(raw string) string {
	lower := strings.ToLower(strings.TrimSpace(raw))
	if strings.HasPrefix(lower, "zh") {
		return LocaleZhCN
	}
	return LocaleEnUS
}

// Catalog is a parsed, normalized locale handle created once at L0 so callers
// can render multiple translations without re-normalizing the locale tag.
type Catalog struct {
	locale string
}

// ForLocale normalizes raw once at L0 and returns a reusable Catalog handle.
func ForLocale(raw string) Catalog {
	return Catalog{locale: NormalizeLocale(raw)}
}

// T resolves a key from packages/i18n/locales/<locale>/im.json without re-normalizing the locale.
func (c Catalog) T(key string, params map[string]string) string {
	loadOnce.Do(loadCatalogs)
	tmpl, ok := catalogs[c.locale][key]
	if !ok || tmpl == "" {
		tmpl, ok = catalogs[LocaleEnUS][key]
	}
	if !ok || tmpl == "" {
		return key
	}
	for k, v := range params {
		tmpl = strings.ReplaceAll(tmpl, "{{"+k+"}}", v)
	}
	return tmpl
}
