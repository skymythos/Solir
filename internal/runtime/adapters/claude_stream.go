package adapters

import (
	"cmp"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

type claudeTurnState struct {
	structuredTurn
	suggestion       string
	predictionTimer  *time.Timer
	resultID         string
	claudeSessionID  string
	assistantText    strings.Builder
	resultText       string
	sawTextDelta     bool
	sawThinkingDelta bool
	separateThinking bool
	completed        bool
	turnErr          error
	subagents        map[string]SubagentEvent
	pendingTools     map[string]claudePendingTool
}

func consumeClaudeStream(
	stdout io.Reader,
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	sess *activeClaudeSession,
) error {
	return agentio.ScanJSONObjects(stdout, agentio.MaxScanLineBytes, func(line string) {
		dispatchClaudeLine(line, parsed, state, sess)
	})
}

func dispatchClaudeLine(
	line string,
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	sess *activeClaudeSession,
) {
	var rec claudeNDJSONRecord
	if err := json.Unmarshal([]byte(line), &rec); err != nil {
		return
	}
	if rec.Type == "prompt_suggestion" && rec.ParentToolUseID == "" {
		state.observeSuggestion(parsed, rec)
		return
	}
	if state.completed && parsed.prediction != PredictionOff {
		return
	}
	if rec.ParentToolUseID != "" {
		switch rec.Type {
		case "control_request", "control_cancel_request":
			applyClaudeRecord(rec, parsed, state, sess)
		case "assistant", "user":
			handleClaudeChildTools(rec, parsed, state)
		}
		return
	}
	state.observeIdentity(rec)
	applyClaudeRecord(rec, parsed, state, sess)
}

func handleClaudeChildTools(rec claudeNDJSONRecord, parsed *parsedTurnRequest, parent *claudeTurnState) {
	msg := rec.Message
	if msg == nil {
		return
	}
	child := &claudeTurnState{model: firstNonEmpty(msg.Model, parent.subagents[rec.ParentToolUseID].Model), subagents: parent.subagents, pendingTools: parent.pendingTools}
	if rec.Type == "user" {
		handleClaudeUserToolResults(msg, parsed, child)
		return
	}
	for _, block := range msg.Content {
		if block.Type == "tool_use" {
			handleClaudeToolUse(block, parsed, child)
		}
	}
}

func applyClaudeRecord(rec claudeNDJSONRecord, parsed *parsedTurnRequest, state *claudeTurnState, sess *activeClaudeSession) {
	switch rec.Type {
	case "system":
		if rec.Model != "" {
			state.model = rec.Model
		}
	case "control_cancel_request":
		sess.ctrlMu.Lock()
		delete(sess.pendingControls, rec.RequestID)
		sess.ctrlMu.Unlock()
	case "control_request":
		handleClaudeControlRequest(rec, parsed, sess)
	case "content_block_delta":
		handleClaudeDelta(rec.Delta, parsed, state)
	case "stream_event":
		handleClaudeStreamEvent(rec.Event, parsed, state)
	case "assistant":
		handleClaudeAssistant(rec.Message, parsed, state)
	case "user":
		handleClaudeUserToolResults(rec.Message, parsed, state)
	case "result":
		handleClaudeResult(rec, parsed, state, sess)
	case "error":
		handleClaudeErrorRecord(rec, parsed, state)
	}
}

func handleClaudeStreamEvent(ev *claudeStreamEvent, parsed *parsedTurnRequest, state *claudeTurnState) {
	if ev == nil {
		return
	}
	if ev.Type == "content_block_delta" {
		handleClaudeDelta(ev.Delta, parsed, state)
	}
	emitClaudeLiveUsage(ev.Usage, parsed, state)
}

func emitClaudeLiveUsage(usage *claudeUsage, parsed *parsedTurnRequest, state *claudeTurnState) {
	if usage == nil {
		return
	}
	state.updateTokens(usage.InputTokens, usage.OutputTokens, usage.CacheReadInputTokens, usage.CacheCreationInputTokens)
	if state.inputTokens+state.outputTokens > 0 {
		parsed.sink(state.usageEvent(parsed))
	}
}

func handleClaudeDelta(delta *claudeDelta, parsed *parsedTurnRequest, state *claudeTurnState) {
	if delta == nil {
		return
	}
	switch delta.Type {
	case "text_delta":
		if delta.Text == "" {
			return
		}
		clean := parsed.scrub(delta.Text)
		state.text.WriteString(clean)
		state.sawTextDelta = true
		state.emitDelta(parsed, EventTextDelta, clean)
	case "thinking_delta":
		if delta.Thinking == "" {
			return
		}
		thought := parsed.scrub(delta.Thinking)
		if state.separateThinking {
			thought = "\n\n" + thought
		}
		state.separateThinking = false
		state.sawThinkingDelta = true
		state.emitDelta(parsed, EventThinkingDelta, thought)
	}
}

func handleClaudeAssistant(msg *claudeMessage, parsed *parsedTurnRequest, state *claudeTurnState) {
	if msg == nil {
		return
	}
	if msg.Model != "" {
		state.model = msg.Model
	}
	emitClaudeLiveUsage(msg.Usage, parsed, state)
	for _, block := range msg.Content {
		handleClaudeAssistantBlock(block, parsed, state)
	}
	state.sawTextDelta = false
	state.separateThinking = state.sawThinkingDelta
	state.sawThinkingDelta = false
}

func handleClaudeAssistantBlock(block claudeContentBlock, parsed *parsedTurnRequest, state *claudeTurnState) {
	switch block.Type {
	case "text":
		if block.Text == "" {
			return
		}
		clean := parsed.scrub(block.Text)
		state.assistantText.WriteString(clean)
		if state.sawTextDelta {
			return
		}
		state.emitDelta(parsed, EventTextDelta, clean)
	case "thinking":
		if block.Thinking == "" || state.sawThinkingDelta {
			return
		}
		state.emitDelta(parsed, EventThinkingDelta, parsed.scrub(block.Thinking))
	case "tool_use":
		handleClaudeToolUse(block, parsed, state)
	}
}

func handleClaudeResult(
	rec claudeNDJSONRecord,
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	sess *activeClaudeSession,
) {
	applyClaudeUsage(rec, state)
	if rec.Result != "" {
		state.resultText = parsed.scrub(rec.Result)
	}
	if rec.IsError {
		msg := firstNonEmpty(state.resultText, "claude turn failed")
		state.turnErr = classifyErrorWithContext(parsed.toolID, msg, "")
		parsed.emitError(msg)
	}
	parsed.sink(parsed.completedEvent(state.buildResult()))
	state.completed = true
	if parsed.prediction != PredictionOff && state.turnErr == nil && sess.expirePrediction != nil {
		state.predictionTimer = predictionExpiry(sess.expirePrediction)
	}
	sess.closeStdin()
}

func applyClaudeUsage(rec claudeNDJSONRecord, state *claudeTurnState) {
	state.model = cmp.Or(rec.Model, state.model)
	state.costUSD = positiveOr(rec.TotalCostUSD, state.costUSD)
	if rec.Usage != nil {
		state.inputTokens = rec.Usage.InputTokens
		state.outputTokens = rec.Usage.OutputTokens
		state.cacheReadTokens = rec.Usage.CacheReadInputTokens
		state.cacheWriteTokens = rec.Usage.CacheCreationInputTokens
	}
	if state.model == "" && len(rec.ModelUsage) == 1 {
		for model := range rec.ModelUsage {
			state.model = model
		}
	}
	mu, ok := rec.ModelUsage[state.model]
	if !ok {
		return
	}
	if state.costUSD == 0 && mu.CostUSD > 0 {
		state.costUSD = mu.CostUSD
	}
	if state.inputTokens == 0 && state.outputTokens == 0 {
		state.updateTokens(mu.InputTokens, mu.OutputTokens, mu.CacheReadInputTokens, mu.CacheCreationInputTokens)
	}
}

func handleClaudeErrorRecord(rec claudeNDJSONRecord, parsed *parsedTurnRequest, state *claudeTurnState) {
	rawMsg := rec.Result
	errType := ""
	if rec.Error != nil {
		errType = strings.TrimSpace(rec.Error.Type)
		rawMsg = cmp.Or(rec.Error.Message, rawMsg)
	}
	clean := parsed.scrub(firstNonEmpty(rawMsg, errType, "claude stream error"))
	state.turnErr = classifyErrorWithContext(parsed.toolID, clean, errType)
	parsed.emitError(clean)
}

func (s *claudeTurnState) buildResult() TurnResult {
	res := s.structuredTurn.buildResult()
	res.Text = cmp.Or(s.resultText, res.Text, s.assistantText.String())
	return res
}

func finalizeClaudeTurn(
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	stderrRing *agentio.Stderr,
	scanErr, waitErr, ctxErr error,
) (TurnResult, error) {
	res := state.buildResult()
	if state.turnErr != nil {
		return res, enrichClaudeTurnError(parsed.toolID, state.turnErr, stderrRing)
	}
	if ctxErr != nil {
		parsed.emitError(parsed.scrub(ctxErr.Error()))
		return res, ctxErr
	}
	if scanErr != nil {
		parsed.emitError(parsed.scrub(scanErr.Error()))
		return res, fmt.Errorf("read claude stream: %w", scanErr)
	}
	if waitErr != nil {
		msg := "claude exited: " + cmp.Or(stderrRing.Text(), waitErr.Error())
		cleanMsg := parsed.scrub(msg)
		parsed.emitError(cleanMsg)
		if rl := ClassifyRateLimitText(parsed.toolID, cleanMsg); rl != nil {
			return res, rl
		}
		return res, fmt.Errorf("%s: %w", msg, waitErr)
	}
	if !state.completed {
		parsed.sink(parsed.completedEvent(res))
	}
	return res, nil
}

func enrichClaudeTurnError(toolID string, turnErr error, stderrRing *agentio.Stderr) error {
	if _, ok := IsRateLimitError(turnErr); ok {
		return turnErr
	}
	stderrText := stderrRing.Text()
	if stderrText == "" {
		return turnErr
	}
	if rl := ClassifyRateLimitText(toolID, turnErr.Error()+"\n"+stderrText); rl != nil {
		rl.RawMessage = turnErr.Error()
		return rl
	}
	return turnErr
}

func (state *claudeTurnState) observeIdentity(rec claudeNDJSONRecord) {
	if rec.Type == "assistant" && rec.ParentToolUseID == "" && claudeMessagePattern.MatchString(rec.UUID) {
		state.resultID = rec.UUID
	}
	if rec.SessionID != "" && (rec.Type == "result" || rec.Type == "system" && rec.Subtype == "init") {
		if state.claudeSessionID != "" && state.claudeSessionID != rec.SessionID {
			state.turnErr = ErrSessionNotActive
		}
		state.claudeSessionID = rec.SessionID
	}
}
