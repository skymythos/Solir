package adapters

import "testing"

func TestClaudeAndACPDiffFormatting(t *testing.T) {
	const before, after = "old\nline\n", "sk-secret-1234\n"
	text, added, deleted := synthesizeClaudeDiffPatch("edit", &claudeEditInput{OldString: before, NewString: after}, testSecretScrubber)
	if text != "-old\n-line\n+[REDACTED]\n" || added != 1 || deleted != 2 {
		t.Fatalf("Claude hunk %q +%d -%d", text, added, deleted)
	}
	diff := buildACPDiffContent(acpContentItem{OldText: before, NewText: "new\n"})
	if diff.Diff != "-old\n-line\n+new" || diff.Added != 1 || diff.Deleted != 2 {
		t.Fatalf("ACP hunk %+v", diff)
	}
}

func TestClaudeSelectionKeepsChildUsageSeparate(t *testing.T) {
	var events []CanonicalEvent
	p := &parsedTurnRequest{scrub: identityScrub, sink: func(e CanonicalEvent) { events = append(events, e) }}
	state := &claudeTurnState{pendingTools: map[string]claudePendingTool{}, subagents: map[string]SubagentEvent{}}
	sess := &activeClaudeSession{}
	for _, line := range []string{
		`{"type":"system","subtype":"init","session_id":"main","model":"sonnet"}`,
		`{"type":"assistant","message":{"model":"sonnet","usage":{"input_tokens":12},"content":[{"type":"text","text":"answer"}]}}`,
		`{"type":"stream_event","parent_tool_use_id":"task","event":{"usage":{"input_tokens":150}}}`,
		`{"type":"assistant","parent_tool_use_id":"task","message":{"model":"haiku","usage":{"input_tokens":200},"content":[{"type":"text","text":"nested"},{"type":"tool_use","id":"read","name":"Read","input":{"file_path":"a"}}]}}`,
		`{"type":"result","parent_tool_use_id":"task","session_id":"child","model":"haiku","result":"child","usage":{"input_tokens":999}}`,
		`{"type":"result","session_id":"main","modelUsage":{"haiku":{"inputTokens":200,"costUSD":1},"sonnet":{"inputTokens":12,"costUSD":2}}}`,
	} {
		dispatchClaudeLine(line, p, state, sess)
	}
	if state.turnErr != nil || state.claudeSessionID != "main" || !state.completed {
		t.Fatalf("wrong root identity or completion: %q %v", state.claudeSessionID, state.turnErr)
	}
	if len(events) != 4 || events[0].Kind != EventUsageUpdated || events[1].Kind != EventTextDelta || events[2].Kind != EventToolCall || events[2].Model != "haiku" || events[3].Kind != EventTurnCompleted {
		t.Fatalf("unexpected events %+v", events)
	}
	if got := state.buildResult(); got.Model != "sonnet" || got.InputTokens != 12 || got.CostUSD != 2 || got.Text != "answer" {
		t.Fatalf("wrong root result %+v", got)
	}
}

func TestClaudeSelectionUsesOnlyMatchingModelUsage(t *testing.T) {
	rec := claudeNDJSONRecord{ModelUsage: map[string]claudeModelUsage{"root": {InputTokens: 7}, "child": {InputTokens: 45}}}
	state := &claudeTurnState{}
	applyClaudeUsage(rec, state)
	if state.model != "" || state.inputTokens != 0 {
		t.Fatalf("inferred model from mixed usage %+v", state.buildResult())
	}
	state.model = "root"
	applyClaudeUsage(rec, state)
	if state.inputTokens != 7 {
		t.Fatalf("wrong per-model usage %+v", state.buildResult())
	}
}
