package adapters

import (
	"encoding/json"
	"testing"
)

func TestCodexUsagePrecedenceAndPartialUpdates(t *testing.T) {
	var events []CanonicalEvent
	p := &parsedTurnRequest{sink: func(e CanonicalEvent) { events = append(events, e) }}
	state := &codexTurnState{model: "alpha"}
	handleCodexTokenUsage(json.RawMessage(`{"inputTokens":70,"outputTokens":19,"cacheWriteInputTokens":9,"cacheWriteTokens":7,"costUsd":0.5}`), p, state)
	handleCodexTokenUsage(json.RawMessage(`{"usage":{"inputTokens":65},"tokenUsage":{"modelContextWindow":1000,"last":{"inputTokens":11,"cachedInputTokens":2},"total":{"inputTokens":80}}}`), p, state)
	handleCodexTokenUsage(json.RawMessage(`{"tokenUsage":{"last":{"cacheWriteTokens":20},"total":{"outputTokens":3,"cacheWriteInputTokens":4}}}`), p, state)
	handleCodexTokenUsage(json.RawMessage(`{"usage":{"inputTokens":8,"costUsd":0.1},"inputTokens":12}`), p, state)
	if len(events) != 4 || events[0].CacheWriteTokens != 7 || events[1].InputTokens != 11 || events[1].CostUSD != 0.5 {
		t.Fatalf("wrong usage source %+v", events)
	}
	last := events[3]
	if last.Model != "alpha" || last.InputTokens != 8 || last.OutputTokens != 3 || last.CacheReadTokens != 2 || last.CacheWriteTokens != 4 || last.ContextWindow != 1000 || last.CostUSD != 0.1 {
		t.Fatalf("wrong final usage %+v", last)
	}
}

func TestACPUsageDistinguishesContextFromInput(t *testing.T) {
	var events []CanonicalEvent
	p := &parsedTurnRequest{sink: func(e CanonicalEvent) { events = append(events, e) }}
	state := &acpTurnState{model: "beta"}
	handleACPSessionUpdate(json.RawMessage(`{"update":{"sessionUpdate":"usage_update","used":60,"size":500}}`), p, state)
	if len(events) != 1 || events[0].InputTokens != 60 || state.inputTokens != 0 || events[0].ContextWindow != 500 {
		t.Fatalf("context became billed input %+v", events)
	}
	handleACPSessionUpdate(json.RawMessage(`{"update":{"sessionUpdate":"usage_update","usage":{"contextWindow":400,"inputTokens":42,"outputTokens":3,"cacheReadTokens":7,"cachedReadTokens":3},"_meta":{"antigravity":{"turnUsage":{"inputTokens":12,"cacheWriteTokens":1,"cachedWriteTokens":5,"costUsd":0.25}}}}}`), p, state)
	if len(events) != 2 {
		t.Fatalf("expected one combined update %+v", events)
	}
	last := events[1]
	if last.Model != "beta" || last.InputTokens != 12 || last.OutputTokens != 3 || last.ContextWindow != 400 || last.CacheReadTokens != 7 || last.CacheWriteTokens != 5 || last.CostUSD != 0.25 {
		t.Fatalf("incorrect usage merge %+v", last)
	}
}

func TestClaudeLiveUsageDoesNotOverrideFinalTotals(t *testing.T) {
	var events []CanonicalEvent
	p := &parsedTurnRequest{sink: func(e CanonicalEvent) { events = append(events, e) }}
	state := &claudeTurnState{model: "gamma"}
	emitClaudeLiveUsage(&claudeUsage{InputTokens: 12, OutputTokens: 10, CacheReadInputTokens: 3}, p, state)
	emitClaudeLiveUsage(&claudeUsage{OutputTokens: 4, CacheCreationInputTokens: 6}, p, state)
	if len(events) != 2 || events[1].InputTokens != 12 || events[1].OutputTokens != 4 || events[1].CacheReadTokens != 3 || events[1].CacheWriteTokens != 6 {
		t.Fatalf("incorrect live usage %+v", events)
	}
	applyClaudeUsage(claudeNDJSONRecord{Usage: &claudeUsage{OutputTokens: 2}}, state)
	if result := state.buildResult(); result.InputTokens != 0 || result.OutputTokens != 2 || result.CacheReadTokens != 0 || result.CacheWriteTokens != 0 {
		t.Fatalf("incorrect final usage %+v", result)
	}
}
