package tools

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	maxCatalogBytes   = 8 << 20
	maxCatalogOptions = 256
	maxOptionChars    = 128
	maxCatalogEfforts = 32
)

var errCatalogLimit = errors.New("bundled catalog exceeds output limit")

type catalogBytes []byte

func (out *catalogBytes) Write(p []byte) (int, error) {
	if len(p) > maxCatalogBytes-len(*out) {
		return 0, errCatalogLimit
	}
	*out = append(*out, p...)
	return len(p), nil
}

type bundledCodexModel struct {
	Slug          string `json:"slug"`
	Visibility    string `json:"visibility"`
	ContextWindow int64  `json:"context_window"`
	Levels        []struct {
		Effort string `json:"effort"`
	} `json:"supported_reasoning_levels"`
}

type codexCatalogCache struct {
	slot  chan struct{}
	key   versionCacheKey
	entry cachedCLIModels
}

func newCodexCatalogCache() *codexCatalogCache {
	return &codexCatalogCache{slot: make(chan struct{}, 1)}
}

var bundledCodex = newCodexCatalogCache()

func bundledCodexCatalog(ctx context.Context, path string) RuntimeModelCatalog {
	run, cancel := versionProbeBudget.bind(ctx)
	defer cancel()
	return bundledCodex.lookup(run, path)
}

func catalogKey(path string) versionCacheKey {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return versionCacheKey{}
	}
	return versionCacheKey{path: path, modTimeNano: info.ModTime().UnixNano(), size: info.Size()}
}

func (cache *codexCatalogCache) lookup(ctx context.Context, path string) RuntimeModelCatalog {
	if !filepath.IsAbs(path) || ctx.Err() != nil {
		return CatalogForCLI("codex")
	}
	select {
	case <-ctx.Done():
		return CatalogForCLI("codex")
	case cache.slot <- struct{}{}:
		defer func() { <-cache.slot }()
	}
	key := catalogKey(path)
	if key.path == "" || ctx.Err() != nil {
		return CatalogForCLI("codex")
	}
	if key == cache.key && time.Since(cache.entry.fetchedAt) < modelCatalogTTL {
		return cache.entry.catalog.snapshot()
	}
	cat := probeCodexCatalog(ctx, path)
	if len(cat.Models) == 0 || catalogKey(path) != key || ctx.Err() != nil {
		return CatalogForCLI("codex")
	}
	cache.key = key
	cache.entry = cachedCLIModels{catalog: cat, fetchedAt: time.Now()}
	return cat.snapshot()
}

func probeCodexCatalog(ctx context.Context, path string) RuntimeModelCatalog {
	dir, err := os.MkdirTemp("", "solir-catalog-*")
	if err != nil {
		return RuntimeModelCatalog{}
	}
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			slog.Warn("remove temporary catalog directory", "err", err)
		}
	}()
	home, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return RuntimeModelCatalog{}
	}
	envPath := strings.Join([]string{filepath.Dir(path), "/usr/bin", "/bin"}, string(os.PathListSeparator))
	cmd := exec.CommandContext(ctx, path, "debug", "models", "--bundled")
	cmd.Dir = home
	cmd.Env = []string{"PATH=" + envPath, "HOME=" + home, "USERPROFILE=" + home, "CODEX_HOME=" + home}
	var out catalogBytes
	cmd.Stdout = &out
	if cmd.Run() != nil {
		return RuntimeModelCatalog{}
	}
	return parseBundledCodex(out)
}

func parseBundledCodex(raw []byte) RuntimeModelCatalog {
	var data struct {
		Models []bundledCodexModel `json:"models"`
	}
	if json.Unmarshal(raw, &data) != nil || len(data.Models) > maxCatalogOptions {
		return RuntimeModelCatalog{}
	}
	cat := RuntimeModelCatalog{
		DefaultModel: "auto", Models: []string{"auto"},
		DefaultContextWindow: builtinModelCatalog["codex"].DefaultContextWindow,
		ModelEffortLevels:    map[string][]string{},
		ModelContextWindows:  map[string]int64{},
	}
	for _, row := range data.Models {
		if row.Visibility != "list" || !catalogOption(row.Slug) || row.Slug == "auto" || slices.Contains(cat.Models, row.Slug) {
			continue
		}
		cat.Models = append(cat.Models, row.Slug)
		cat.ModelEffortLevels[row.Slug] = row.efforts()
		if row.ContextWindow > 0 {
			cat.ModelContextWindows[row.Slug] = row.ContextWindow
		}
	}
	if len(cat.Models) == 1 {
		return RuntimeModelCatalog{}
	}
	return cat
}

func (m bundledCodexModel) efforts() []string {
	levels := []string{}
	if len(m.Levels) > maxCatalogEfforts {
		return levels
	}
	for _, l := range m.Levels {
		if catalogOption(l.Effort) && !slices.Contains(levels, l.Effort) {
			levels = append(levels, l.Effort)
		}
	}
	return levels
}

func catalogOption(s string) bool {
	return len(s) <= maxOptionChars && plainCLIOption(s)
}

func plainCLIOption(s string) bool {
	if len(s) == 0 || !isASCIIAlphaNum(s[0]) {
		return false
	}
	for i := range len(s) {
		if !isModelIDChar(s[i]) {
			return false
		}
	}
	return true
}
