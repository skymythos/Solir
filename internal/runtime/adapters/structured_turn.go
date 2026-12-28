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

func positiveOr[T int64 | float64](n, fallback T) T {
	if n > 0 {
		return n
	}
	return fallback
}

func (s *structuredTurn) updateTokens(input, output, read, write int64) {
	s.inputTokens = positiveOr(input, s.inputTokens)
	s.outputTokens = positiveOr(output, s.outputTokens)
	s.cacheReadTokens = positiveOr(read, s.cacheReadTokens)
	s.cacheWriteTokens = positiveOr(write, s.cacheWriteTokens)
}

func (s *structuredTurn) emitUsage(parsed *parsedTurnRequest, used int64) {
	ev := s.usageEvent(parsed)
	if ev.InputTokens == 0 && used > 0 {
		ev.InputTokens = used
	}
	ev.ContextWindow = s.contextWindow
	ev.CostUSD = s.costUSD
	parsed.sink(ev)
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

func (p *parsedTurnRequest) emitTurnStarted(model string) {
	ev := p.baseEvent(EventTurnStarted)
	ev.Model = model
	p.sink(ev)
}

func (p *parsedTurnRequest) emitError(message string) {
	ev := p.baseEvent(EventError)
	ev.ErrMsg = message
	p.sink(ev)
}

func (s *structuredTurn) emitDelta(p *parsedTurnRequest, kind EventKind, text string) {
	ev := p.baseEvent(kind)
	ev.Text = text
	ev.Model = s.model
	p.sink(ev)
}

func (parsed *parsedTurnRequest) reportWorkerError(err error) *RateLimitError {
	clean := parsed.scrub(err.Error())
	parsed.emitError(clean)
	return ClassifyRateLimitText(parsed.toolID, clean)
}
