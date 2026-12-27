package adapters

import (
	"strings"
)

type structuredTurn struct {
	model            string
	text             strings.Builder
	inputTokens      int64
	outputTokens     int64
	cacheReadTokens  int64
	cacheWriteTokens int64
	contextWindow    int64
	costUSD          float64
}

func (s *structuredTurn) buildResult() TurnResult {
	return TurnResult{
		Text:             s.text.String(),
		Model:            s.model,
		InputTokens:      s.inputTokens,
		OutputTokens:     s.outputTokens,
		CacheReadTokens:  s.cacheReadTokens,
		CacheWriteTokens: s.cacheWriteTokens,
		ContextWindow:    s.contextWindow,
		CostUSD:          s.costUSD,
		Tier:             TierStructured,
	}
}

func (s *structuredTurn) usageEvent(parsed *parsedTurnRequest) CanonicalEvent {
	ev := parsed.baseEvent(EventUsageUpdated)
	ev.Model = s.model
	ev.InputTokens = s.inputTokens
	ev.OutputTokens = s.outputTokens
	ev.CacheReadTokens = s.cacheReadTokens
	ev.CacheWriteTokens = s.cacheWriteTokens
	return ev
}

func (parsed *parsedTurnRequest) completedEvent(res TurnResult) CanonicalEvent {
	ev := parsed.baseEvent(EventTurnCompleted)
	ev.Text = res.Text
	ev.Model = res.Model
	ev.InputTokens = res.InputTokens
	ev.OutputTokens = res.OutputTokens
	ev.CacheReadTokens = res.CacheReadTokens
	ev.CacheWriteTokens = res.CacheWriteTokens
	ev.CostUSD = res.CostUSD
	return ev
}

func (parsed *parsedTurnRequest) reportWorkerError(err error) *RateLimitError {
	clean := parsed.scrub(err.Error())
	ev := parsed.baseEvent(EventError)
	ev.ErrMsg = clean
	parsed.sink(ev)
	return ClassifyRateLimitText(parsed.toolID, clean)
}
