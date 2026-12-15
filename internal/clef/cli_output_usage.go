package clef

import (
	"encoding/json"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

type parsedCLIOutput struct {
	Text  string
	Usage *clefpb.ContextUsage
}

func parseCLIOutputAndUsage(toolID, model, rawOut string) parsedCLIOutput {
	trimmed := strings.TrimSpace(rawOut)
	if trimmed == "" {
		return parsedCLIOutput{Text: ""}
	}
	cli := strings.ToLower(strings.TrimSpace(toolID))
	switch cli {
	case "claude", "agy":
		if parsed, ok := parseClaudeStyleJSON(cli, model, trimmed); ok {
			return parsed
		}
	case "codex":
		if parsed, ok := parseCodexNDJSON(cli, model, trimmed); ok {
			return parsed
		}
	case "gemini":
		if parsed, ok := parseGeminiJSON(cli, model, trimmed); ok {
			return parsed
		}
	case "qwen":
		if parsed, ok := parseGeminiJSON(cli, model, trimmed); ok {
			return parsed
		}
		if parsed, ok := parseClaudeStyleJSON(cli, model, trimmed); ok {
			return parsed
		}
	}
	return parsedCLIOutput{Text: trimmed}
}

type claudeJSONError struct {
	Message string `json:"message"`
}

type claudeJSONResult struct {
	Type         string           `json:"type"`
	Result       string           `json:"result"`
	Response     string           `json:"response"`
	IsError      bool             `json:"is_error"`
	APIError     string           `json:"api_error"`
	Error        *claudeJSONError `json:"error"`
	TotalCostUSD float64          `json:"total_cost_usd"`
	CostUSD      float64          `json:"cost_usd"`
	Usage        *claudeJSONUsage `json:"usage"`
	ModelUsage   map[string]struct {
		InputTokens              int64   `json:"inputTokens"`
		CacheReadInputTokens     int64   `json:"cacheReadInputTokens"`
		CacheCreationInputTokens int64   `json:"cacheCreationInputTokens"`
		OutputTokens             int64   `json:"outputTokens"`
		ContextWindow            int64   `json:"contextWindow"`
		CostUSD                  float64 `json:"costUSD"`
	} `json:"modelUsage"`
}

type claudeJSONUsage struct {
	InputTokens              int64   `json:"input_tokens"`
	CacheReadInputTokens     int64   `json:"cache_read_input_tokens"`
	CacheCreationInputTokens int64   `json:"cache_creation_input_tokens"`
	CacheReadTokens          int64   `json:"cache_read_tokens"`
	CacheWriteTokens         int64   `json:"cache_write_tokens"`
	OutputTokens             int64   `json:"output_tokens"`
	TotalTokens              int64   `json:"total_tokens"`
	CostUSD                  float64 `json:"cost_usd"`
}

func hasClaudeJSONPayload(item claudeJSONResult) bool {
	if item.Result != "" || item.Response != "" || item.Usage != nil {
		return true
	}
	return item.Error != nil && strings.TrimSpace(item.Error.Message) != ""
}

func resolveClaudeText(res claudeJSONResult, fallbackText string) string {
	if text := strings.TrimSpace(res.Result); text != "" {
		return text
	}
	if text := strings.TrimSpace(res.Response); text != "" {
		return text
	}
	if res.Error != nil {
		if text := strings.TrimSpace(res.Error.Message); text != "" {
			return text
		}
	}
	return fallbackText
}

func parseClaudeStyleJSON(cli, model, trimmed string) (parsedCLIOutput, bool) {
	var single claudeJSONResult
	if err := json.Unmarshal([]byte(trimmed), &single); err == nil && hasClaudeJSONPayload(single) {
		return buildClaudeParsedResult(cli, model, single, trimmed), true
	}
	var last claudeJSONResult
	found := false
	for line := range strings.SplitSeq(trimmed, "\n") {
		clean := strings.TrimSpace(line)
		if !strings.HasPrefix(clean, "{") {
			continue
		}
		var item claudeJSONResult
		if err := json.Unmarshal([]byte(clean), &item); err != nil {
			continue
		}
		if item.Type == "result" || hasClaudeJSONPayload(item) {
			last = item
			found = true
		}
	}
	if !found {
		return parsedCLIOutput{}, false
	}
	return buildClaudeParsedResult(cli, model, last, trimmed), true
}

func resolveTotalTokens(explicitTotal, inTok, cachedTok, outTok int64) int64 {
	if explicitTotal > 0 {
		return explicitTotal
	}
	return inTok + cachedTok + outTok
}

type claudeUsageTotals struct {
	inTok         int64
	cachedTok     int64
	cacheWriteTok int64
	outTok        int64
	explicitTotal int64
	costUSD       float64
}

func resolveClaudeCostUSD(res claudeJSONResult) float64 {
	if res.TotalCostUSD > 0 {
		return res.TotalCostUSD
	}
	if res.CostUSD > 0 {
		return res.CostUSD
	}
	if res.Usage != nil && res.Usage.CostUSD > 0 {
		return res.Usage.CostUSD
	}
	var sum float64
	for _, mu := range res.ModelUsage {
		if mu.CostUSD > 0 {
			sum += mu.CostUSD
		}
	}
	return sum
}

func mergeClaudeModelUsage(res claudeJSONResult, cli, model string, totals claudeUsageTotals) *clefpb.ContextUsage {
	var ctxWin int64
	resolvedModel := strings.TrimSpace(model)
	for mName, mu := range res.ModelUsage {
		if resolvedModel == "" {
			resolvedModel = mName
		}
		if mu.ContextWindow > 0 && (ctxWin == 0 || mName == resolvedModel) {
			ctxWin = mu.ContextWindow
		}
		if totals.inTok == 0 && totals.outTok == 0 {
			totals.inTok = mu.InputTokens
			totals.cachedTok = mu.CacheReadInputTokens + mu.CacheCreationInputTokens
			totals.cacheWriteTok = mu.CacheCreationInputTokens
			totals.outTok = mu.OutputTokens
		}
		if totals.cacheWriteTok == 0 && mu.CacheCreationInputTokens > 0 {
			totals.cacheWriteTok = mu.CacheCreationInputTokens
		}
	}
	total := resolveTotalTokens(totals.explicitTotal, totals.inTok, totals.cachedTok, totals.outTok)
	if total <= 0 {
		return nil
	}
	if ctxWin <= 0 {
		ctxWin = tools.ContextWindowForModel(cli, resolvedModel)
	}
	return &clefpb.ContextUsage{
		InputTokens:      totals.inTok,
		CachedTokens:     totals.cachedTok,
		CacheWriteTokens: totals.cacheWriteTok,
		OutputTokens:     totals.outTok,
		TotalTokens:      total,
		ContextWindow:    ctxWin,
		Model:            resolvedModel,
		Cli:              cli,
		Source:           "reported",
		CostUsd:          totals.costUSD,
	}
}

func buildClaudeParsedResult(cli, model string, res claudeJSONResult, fallbackText string) parsedCLIOutput {
	text := resolveClaudeText(res, fallbackText)
	totals := claudeUsageTotals{costUSD: resolveClaudeCostUSD(res)}
	if res.Usage != nil {
		totals.inTok = res.Usage.InputTokens
		totals.cachedTok = res.Usage.CacheReadInputTokens + res.Usage.CacheCreationInputTokens + res.Usage.CacheReadTokens
		totals.cacheWriteTok = res.Usage.CacheCreationInputTokens + res.Usage.CacheWriteTokens
		totals.outTok = res.Usage.OutputTokens
		totals.explicitTotal = res.Usage.TotalTokens
	}
	return parsedCLIOutput{
		Text:  text,
		Usage: mergeClaudeModelUsage(res, cli, model, totals),
	}
}

type codexEventLine struct {
	Type string `json:"type"`
	Item *struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"item"`
	Usage *struct {
		InputTokens       int64   `json:"input_tokens"`
		CachedInputTokens int64   `json:"cached_input_tokens"`
		CacheWriteTokens  int64   `json:"cache_write_tokens"`
		OutputTokens      int64   `json:"output_tokens"`
		CostUSD           float64 `json:"cost_usd"`
	} `json:"usage"`
}

func buildCodexTurnUsage(cli, model string, ev codexEventLine) *clefpb.ContextUsage {
	if ev.Type != "turn.completed" || ev.Usage == nil {
		return nil
	}
	total := ev.Usage.InputTokens + ev.Usage.OutputTokens
	if total <= 0 {
		return nil
	}
	return &clefpb.ContextUsage{
		InputTokens:      ev.Usage.InputTokens,
		CachedTokens:     ev.Usage.CachedInputTokens,
		CacheWriteTokens: ev.Usage.CacheWriteTokens,
		OutputTokens:     ev.Usage.OutputTokens,
		TotalTokens:      total,
		ContextWindow:    tools.ContextWindowForModel(cli, model),
		Model:            strings.TrimSpace(model),
		Cli:              cli,
		Source:           "reported",
		CostUsd:          ev.Usage.CostUSD,
	}
}

func parseCodexNDJSON(cli, model, trimmed string) (parsedCLIOutput, bool) {
	var messages []string
	var usage *clefpb.ContextUsage
	for line := range strings.SplitSeq(trimmed, "\n") {
		clean := strings.TrimSpace(line)
		if !strings.HasPrefix(clean, "{") {
			continue
		}
		var ev codexEventLine
		if err := json.Unmarshal([]byte(clean), &ev); err != nil {
			continue
		}
		if ev.Type == "item.completed" && ev.Item != nil && ev.Item.Type == "agent_message" && ev.Item.Text != "" {
			messages = append(messages, ev.Item.Text)
		}
		if parsedUsage := buildCodexTurnUsage(cli, model, ev); parsedUsage != nil {
			usage = parsedUsage
		}
	}
	if len(messages) == 0 && usage == nil {
		return parsedCLIOutput{}, false
	}
	text := trimmed
	if len(messages) > 0 {
		text = strings.Join(messages, "\n")
	}
	return parsedCLIOutput{Text: text, Usage: usage}, true
}

type geminiJSONResult struct {
	Response string  `json:"response"`
	CostUSD  float64 `json:"cost_usd"`
	Stats    *struct {
		Models map[string]struct {
			Tokens *struct {
				Prompt     int64   `json:"prompt"`
				Cached     int64   `json:"cached"`
				CacheWrite int64   `json:"cache_write"`
				Candidates int64   `json:"candidates"`
				Total      int64   `json:"total"`
				CostUSD    float64 `json:"cost_usd"`
			} `json:"tokens"`
		} `json:"models"`
	} `json:"stats"`
}

type geminiUsageTotals struct {
	inTok         int64
	cachedTok     int64
	cacheWriteTok int64
	outTok        int64
	total         int64
	costUSD       float64
	resolvedModel string
}

func aggregateGeminiUsage(res geminiJSONResult, model string) geminiUsageTotals {
	totals := geminiUsageTotals{
		costUSD:       res.CostUSD,
		resolvedModel: strings.TrimSpace(model),
	}
	if res.Stats == nil {
		return totals
	}
	for mName, mStats := range res.Stats.Models {
		if mStats.Tokens == nil {
			continue
		}
		if totals.resolvedModel == "" {
			totals.resolvedModel = mName
		}
		totals.inTok += mStats.Tokens.Prompt
		totals.cachedTok += mStats.Tokens.Cached
		totals.cacheWriteTok += mStats.Tokens.CacheWrite
		totals.outTok += mStats.Tokens.Candidates
		totals.total += mStats.Tokens.Total
		if res.CostUSD == 0 && mStats.Tokens.CostUSD > 0 {
			totals.costUSD += mStats.Tokens.CostUSD
		}
	}
	if totals.total <= 0 {
		totals.total = totals.inTok + totals.outTok
	}
	return totals
}

func parseGeminiJSON(cli, model, trimmed string) (parsedCLIOutput, bool) {
	var res geminiJSONResult
	if err := json.Unmarshal([]byte(trimmed), &res); err != nil {
		return parsedCLIOutput{}, false
	}
	if res.Response == "" && res.Stats == nil {
		return parsedCLIOutput{}, false
	}
	text := strings.TrimSpace(res.Response)
	if text == "" {
		text = trimmed
	}
	totals := aggregateGeminiUsage(res, model)
	if totals.total <= 0 {
		return parsedCLIOutput{Text: text}, true
	}
	return parsedCLIOutput{
		Text: text,
		Usage: &clefpb.ContextUsage{
			InputTokens:      totals.inTok,
			CachedTokens:     totals.cachedTok,
			CacheWriteTokens: totals.cacheWriteTok,
			OutputTokens:     totals.outTok,
			TotalTokens:      totals.total,
			ContextWindow:    tools.ContextWindowForModel(cli, totals.resolvedModel),
			Model:            totals.resolvedModel,
			Cli:              cli,
			Source:           "reported",
			CostUsd:          totals.costUSD,
		},
	}, true
}
