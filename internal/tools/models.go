package tools

import (
	"context"
	"maps"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// RuntimeModelCatalog describes built-in model and effort metadata for an agent CLI.
type RuntimeModelCatalog struct {
	DefaultModel         string
	Models               []string
	DefaultEffort        string
	EffortLevels         []string
	ModelEffortLevels    map[string][]string
	DefaultContextWindow int64
	ModelContextWindows  map[string]int64
}

const (
	agyModelsTTL     = 10 * time.Minute
	agyModelsTimeout = 6 * time.Second
)

var agyEffortOrder = []string{"low", "medium", "high", "xhigh", "max"}

type cachedCLIModels struct {
	catalog   RuntimeModelCatalog
	fetchedAt time.Time
}

var (
	agyModelsMu    sync.RWMutex
	agyModelsCache = make(map[string]cachedCLIModels)
)

var builtinModelCatalog = map[string]RuntimeModelCatalog{
	"claude": {
		DefaultModel:  "claude-sonnet-4-6",
		Models:        []string{"claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5"},
		DefaultEffort: "high",
		EffortLevels:  []string{"low", "medium", "high", "max"},
		ModelEffortLevels: map[string][]string{
			"claude-opus-4-6":   {"low", "medium", "high", "max"},
			"claude-sonnet-4-6": {"low", "medium", "high"},
			"claude-haiku-4-5":  {"low", "medium"},
		},
		DefaultContextWindow: 200_000,
		ModelContextWindows: map[string]int64{
			"claude-opus-4-6":   200_000,
			"claude-sonnet-4-6": 200_000,
			"claude-haiku-4-5":  200_000,
		},
	},
	"codex": {
		DefaultModel:  "auto",
		Models:        []string{"auto", "gpt-5.4", "gpt-5.3-codex", "gpt-5.2-codex", "o4-mini"},
		DefaultEffort: "high",
		EffortLevels:  []string{"low", "medium", "high", "xhigh"},
		ModelEffortLevels: map[string][]string{
			"auto":          {"low", "medium", "high", "xhigh"},
			"gpt-5.4":       {"low", "medium", "high", "xhigh"},
			"gpt-5.3-codex": {"low", "medium", "high", "xhigh"},
			"gpt-5.2-codex": {"low", "medium", "high", "xhigh"},
			"o4-mini":       {"low", "medium", "high"},
		},
		DefaultContextWindow: 400_000,
		ModelContextWindows: map[string]int64{
			"auto":          400_000,
			"gpt-5.4":       400_000,
			"gpt-5.3-codex": 400_000,
			"gpt-5.2-codex": 400_000,
			"o4-mini":       200_000,
		},
	},
	"agy": {
		DefaultModel: "gemini-4-neon",
		Models: []string{
			"gemini-4-neon",
			"gemini-4-carbon",
			"gemini-4-hydrogen",
			"gemini-pro-orchestrator-neon",
			"gemini-pro-orchestrator",
			"gemini-pro-orchestrator-argon",
			"claude-opus-5-5",
			"claude-sonnet-5-5",
		},
		DefaultEffort: "high",
		EffortLevels:  []string{"low", "medium", "high", "xhigh"},
		ModelEffortLevels: map[string][]string{
			"gemini-4-neon":                 {"low", "medium", "high", "xhigh"},
			"gemini-4-carbon":               {"low", "medium", "high"},
			"gemini-4-hydrogen":             {"low", "medium", "high", "xhigh"},
			"gemini-pro-orchestrator-neon":  {},
			"gemini-pro-orchestrator":       {},
			"gemini-pro-orchestrator-argon": {},
			"claude-opus-5-5":               {"low", "medium", "high"},
			"claude-sonnet-5-5":             {"low", "medium", "high"},
		},
		DefaultContextWindow: 1_048_576,
		ModelContextWindows: map[string]int64{
			"gemini-4-neon":                 1_048_576,
			"gemini-4-carbon":               1_048_576,
			"gemini-4-hydrogen":             1_048_576,
			"gemini-pro-orchestrator-neon":  1_048_576,
			"gemini-pro-orchestrator":       1_048_576,
			"gemini-pro-orchestrator-argon": 1_048_576,
			"claude-opus-5-5":               200_000,
			"claude-sonnet-5-5":             200_000,
		},
	},
	"gemini": {
		DefaultModel:  "gemini-2.5-pro",
		Models:        []string{"gemini-2.5-pro", "gemini-2.5-flash"},
		DefaultEffort: "high",
		EffortLevels:  []string{"low", "medium", "high"},
		ModelEffortLevels: map[string][]string{
			"gemini-2.5-pro":   {"low", "medium", "high"},
			"gemini-2.5-flash": {"low", "medium"},
		},
		DefaultContextWindow: 1_048_576,
		ModelContextWindows: map[string]int64{
			"gemini-2.5-pro":   1_048_576,
			"gemini-2.5-flash": 1_048_576,
		},
	},
	"qwen": {
		DefaultModel:         "qwen3-coder-plus",
		Models:               []string{"qwen3-coder-plus", "qwen3-coder-flash"},
		DefaultEffort:        "medium",
		EffortLevels:         []string{"low", "medium", "high"},
		DefaultContextWindow: 262_144,
		ModelContextWindows: map[string]int64{
			"qwen3-coder-plus":  262_144,
			"qwen3-coder-flash": 262_144,
		},
	},
	"pi": {
		DefaultModel:  "claude-sonnet-4-6",
		Models:        []string{"claude-sonnet-4-6", "gpt-5.3-codex"},
		DefaultEffort: "medium",
		EffortLevels:  []string{"low", "medium", "high"},
		ModelEffortLevels: map[string][]string{
			"claude-sonnet-4-6": {"low", "medium", "high"},
			"gpt-5.3-codex":     {"low", "medium", "high"},
		},
		DefaultContextWindow: 200_000,
		ModelContextWindows: map[string]int64{
			"claude-sonnet-4-6": 200_000,
			"gpt-5.3-codex":     400_000,
		},
	},
	"dsh": {
		DefaultModel:  "deepseek-reasoner",
		Models:        []string{"deepseek-reasoner", "deepseek-chat"},
		DefaultEffort: "high",
		EffortLevels:  []string{"low", "medium", "high"},
		ModelEffortLevels: map[string][]string{
			"deepseek-reasoner": {"medium", "high"},
			"deepseek-chat":     {"low", "medium"},
		},
		DefaultContextWindow: 131_072,
		ModelContextWindows: map[string]int64{
			"deepseek-reasoner": 131_072,
			"deepseek-chat":     131_072,
		},
	},
	"opencode": {
		DefaultModel:         "claude-sonnet-4-6",
		Models:               []string{"claude-sonnet-4-6", "gpt-5.3-codex", "gemini-2.5-pro"},
		DefaultEffort:        "medium",
		EffortLevels:         []string{"low", "medium", "high"},
		DefaultContextWindow: 200_000,
		ModelContextWindows: map[string]int64{
			"claude-sonnet-4-6": 200_000,
			"gpt-5.3-codex":     400_000,
			"gemini-2.5-pro":    1_048_576,
		},
	},
	"grok": {
		DefaultModel:  "grok-3",
		Models:        []string{"grok-3", "grok-3-mini"},
		DefaultEffort: "medium",
		EffortLevels:  []string{"low", "medium", "high"},
		ModelEffortLevels: map[string][]string{
			"grok-3":      {"low", "medium", "high"},
			"grok-3-mini": {"low", "medium"},
		},
		DefaultContextWindow: 131_072,
		ModelContextWindows: map[string]int64{
			"grok-3":      131_072,
			"grok-3-mini": 131_072,
		},
	},
}

// InferContextWindow estimates the native context window (tokens) for cliID and modelID.
func InferContextWindow(cliID, modelID string) int64 {
	lower := strings.ToLower(strings.TrimSpace(modelID))
	if strings.Contains(lower, "gemini") || strings.Contains(lower, "gemma") {
		return 1_048_576
	}
	if strings.Contains(lower, "codex") || strings.Contains(lower, "gpt-5") {
		return 400_000
	}
	if strings.Contains(lower, "claude") {
		return 200_000
	}
	if strings.Contains(lower, "qwen") {
		return 262_144
	}
	if strings.Contains(lower, "deepseek") || strings.Contains(lower, "grok") {
		return 131_072
	}
	if cat, ok := builtinModelCatalog[strings.ToLower(strings.TrimSpace(cliID))]; ok && cat.DefaultContextWindow > 0 {
		return cat.DefaultContextWindow
	}
	return 200_000
}

// ContextWindowForModel returns the context window size (tokens) for cliID and modelID.
func ContextWindowForModel(cliID, modelID string) int64 {
	cli := strings.ToLower(strings.TrimSpace(cliID))
	mdl := strings.TrimSpace(modelID)
	if cat, ok := builtinModelCatalog[cli]; ok {
		if w := cat.ModelContextWindows[mdl]; w > 0 {
			return w
		}
		if mdl == "" && cat.DefaultContextWindow > 0 {
			return cat.DefaultContextWindow
		}
	}
	return InferContextWindow(cli, mdl)
}

// CatalogForCLI returns built-in model/effort metadata for cliID.
func CatalogForCLI(cliID string) RuntimeModelCatalog {
	if cat, ok := builtinModelCatalog[cliID]; ok {
		out := cat
		out.ModelContextWindows = maps.Clone(cat.ModelContextWindows)
		return out
	}
	return RuntimeModelCatalog{}
}

// CatalogForCLIWithBinary returns built-in model/effort metadata enriched with
// cached dynamic `agy models` output normalized into base models + per-model efforts.
func CatalogForCLIWithBinary(ctx context.Context, cliID, binaryPath string) RuntimeModelCatalog {
	cat := CatalogForCLI(cliID)
	cleanBin := strings.TrimSpace(binaryPath)
	if cliID != "agy" || cleanBin == "" {
		return cat
	}
	cleanBin = filepath.Clean(cleanBin)
	if cached, ok := readCachedAgyCatalog(cleanBin); ok {
		return cached
	}
	rawModels := probeAgyModels(ctx, cleanBin)
	if len(rawModels) == 0 {
		return cat
	}
	normalized := NormalizeAgyCatalog(rawModels)
	if len(normalized.Models) == 0 {
		return cat
	}
	writeCachedAgyCatalog(cleanBin, normalized)
	return normalized
}

// NormalizeAgyCatalog groups raw `agy models` IDs (e.g. `gemini-4-neon-high`)
// into base model families with sorted per-model effort levels.
func NormalizeAgyCatalog(rawModelIDs []string) RuntimeModelCatalog {
	var models []string
	seenModels := make(map[string]bool)
	effortsByModel := make(map[string]map[string]bool)

	for _, raw := range rawModelIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		base, effort, hasSuffix := splitAgyEffortSuffix(id)
		if !seenModels[base] {
			seenModels[base] = true
			models = append(models, base)
		}
		if effortsByModel[base] == nil {
			effortsByModel[base] = make(map[string]bool)
		}
		if hasSuffix {
			effortsByModel[base][effort] = true
		}
	}
	if len(models) == 0 {
		return RuntimeModelCatalog{}
	}

	modelEffortLevels, globalEfforts := buildOrderedEffortMaps(models, effortsByModel)
	ctxWindows := make(map[string]int64, len(models))
	for _, m := range models {
		ctxWindows[m] = InferContextWindow("agy", m)
	}
	defaultModel := models[0]
	return RuntimeModelCatalog{
		DefaultModel:         defaultModel,
		Models:               models,
		DefaultEffort:        pickPreferredEffort(modelEffortLevels[defaultModel]),
		EffortLevels:         globalEfforts,
		ModelEffortLevels:    modelEffortLevels,
		DefaultContextWindow: ctxWindows[defaultModel],
		ModelContextWindows:  ctxWindows,
	}
}

// ResolveAgyModelVariant maps a normalized base model and effort (e.g. `gemini-4-neon`, `xhigh`)
// back into the wire model ID expected by `agy` (e.g. `gemini-4-neon-xhigh`).
func ResolveAgyModelVariant(model, effort string) (string, string) {
	cleanModel := strings.TrimSpace(model)
	cleanEffort := strings.TrimSpace(strings.ToLower(effort))
	if cleanModel == "" {
		return "", cleanEffort
	}
	allowed, ok := lookupAgyAllowedEfforts(cleanModel)
	if !ok || len(allowed) == 0 {
		return cleanModel, cleanEffort
	}
	chosen := cleanEffort
	if chosen == "" || !slices.Contains(allowed, chosen) {
		chosen = pickPreferredEffort(allowed)
	}
	if chosen == "" {
		return cleanModel, ""
	}
	return cleanModel + "-" + chosen, ""
}

func lookupAgyAllowedEfforts(model string) ([]string, bool) {
	agyModelsMu.RLock()
	for _, entry := range agyModelsCache {
		if levels, ok := entry.catalog.ModelEffortLevels[model]; ok {
			agyModelsMu.RUnlock()
			return levels, true
		}
	}
	agyModelsMu.RUnlock()
	levels, ok := builtinModelCatalog["agy"].ModelEffortLevels[model]
	return levels, ok
}

func splitAgyEffortSuffix(id string) (string, string, bool) {
	for _, effort := range agyEffortOrder {
		suffix := "-" + effort
		if strings.HasSuffix(id, suffix) && len(id) > len(suffix) {
			return strings.TrimSuffix(id, suffix), effort, true
		}
	}
	return id, "", false
}

func buildOrderedEffortMaps(
	models []string,
	effortsByModel map[string]map[string]bool,
) (map[string][]string, []string) {
	perModel := make(map[string][]string, len(models))
	globalSet := make(map[string]bool)
	for _, m := range models {
		set := effortsByModel[m]
		ordered := make([]string, 0, len(set))
		for _, lvl := range agyEffortOrder {
			if set[lvl] {
				ordered = append(ordered, lvl)
				globalSet[lvl] = true
			}
		}
		perModel[m] = ordered
	}
	globalOrdered := make([]string, 0, len(globalSet))
	for _, lvl := range agyEffortOrder {
		if globalSet[lvl] {
			globalOrdered = append(globalOrdered, lvl)
		}
	}
	return perModel, globalOrdered
}

func pickPreferredEffort(levels []string) string {
	if len(levels) == 0 {
		return ""
	}
	if slices.Contains(levels, "high") {
		return "high"
	}
	return levels[0]
}

func readCachedAgyCatalog(binPath string) (RuntimeModelCatalog, bool) {
	agyModelsMu.RLock()
	entry, ok := agyModelsCache[binPath]
	agyModelsMu.RUnlock()
	if !ok || len(entry.catalog.Models) == 0 {
		return RuntimeModelCatalog{}, false
	}
	if time.Since(entry.fetchedAt) >= agyModelsTTL {
		return RuntimeModelCatalog{}, false
	}
	return entry.catalog, true
}

func writeCachedAgyCatalog(binPath string, cat RuntimeModelCatalog) {
	agyModelsMu.Lock()
	agyModelsCache[binPath] = cachedCLIModels{
		catalog:   cat,
		fetchedAt: time.Now(),
	}
	agyModelsMu.Unlock()
}

func probeAgyModels(ctx context.Context, binPath string) []string {
	runCtx, cancel := context.WithTimeout(ctx, agyModelsTimeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, binPath, "models")
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	return ParseAgyModelsOutput(string(out))
}

// ParseAgyModelsOutput extracts ordered, deduplicated model IDs from `agy models` stdout.
func ParseAgyModelsOutput(raw string) []string {
	seen := make(map[string]struct{})
	var out []string
	for rawLine := range strings.SplitSeq(raw, "\n") {
		id := extractAgyModelID(rawLine)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func extractAgyModelID(rawLine string) string {
	line := rawLine
	if idx := strings.LastIndex(line, "\r"); idx >= 0 {
		line = line[idx+1:]
	}
	line = strings.TrimSpace(line)
	if line == "" {
		return ""
	}
	if id, _, hasTab := strings.Cut(line, "\t"); hasTab {
		cand := strings.TrimSpace(id)
		if isValidCLIModelID(cand) {
			return cand
		}
		return ""
	}
	fields := strings.Fields(line)
	if len(fields) < 2 {
		return ""
	}
	cand := fields[0]
	if isValidCLIModelID(cand) {
		return cand
	}
	return ""
}

func isValidCLIModelID(id string) bool {
	if id == "" || !strings.Contains(id, "-") {
		return false
	}
	if !isASCIIAlphaNum(id[0]) {
		return false
	}
	for i := 0; i < len(id); i++ {
		if !isModelIDChar(id[i]) {
			return false
		}
	}
	return true
}

func isASCIIAlphaNum(ch byte) bool {
	return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')
}

func isModelIDChar(ch byte) bool {
	if isASCIIAlphaNum(ch) {
		return true
	}
	return ch == '-' || ch == '.' || ch == '_' || ch == ':'
}
