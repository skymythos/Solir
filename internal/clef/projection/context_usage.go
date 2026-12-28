package projection

import (
	"cmp"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func StreamUsage(toolID string, ev adapters.CanonicalEvent, fallbackModel string) *clefpb.ContextUsage {
	return reportedUsage(&clefpb.ContextUsage{
		Cli: toolID, Model: cmp.Or(strings.TrimSpace(ev.Model), fallbackModel),
		ContextWindow: ev.ContextWindow, CostUsd: ev.CostUSD,
		InputTokens: ev.InputTokens, OutputTokens: ev.OutputTokens,
		CachedTokens: ev.CacheReadTokens, CacheWriteTokens: ev.CacheWriteTokens,
	})
}

func TurnUsage(toolID string, res adapters.TurnResult, fallbackModel string) *clefpb.ContextUsage {
	return reportedUsage(&clefpb.ContextUsage{
		Cli: toolID, Model: cmp.Or(strings.TrimSpace(res.Model), strings.TrimSpace(fallbackModel)),
		ContextWindow: res.ContextWindow, CostUsd: res.CostUSD,
		InputTokens: res.InputTokens, OutputTokens: res.OutputTokens,
		CachedTokens: res.CacheReadTokens, CacheWriteTokens: res.CacheWriteTokens,
	})
}

func reportedUsage(usage *clefpb.ContextUsage) *clefpb.ContextUsage {
	usage.TotalTokens = usage.InputTokens + usage.OutputTokens
	if usage.TotalTokens <= 0 {
		return nil
	}
	if usage.ContextWindow <= 0 {
		usage.ContextWindow = tools.ContextWindowForModel(usage.Cli, usage.Model)
	}
	usage.Source = "reported"
	return usage
}
