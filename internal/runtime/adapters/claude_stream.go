package adapters

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"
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
	sc := newLineScanner(stdout)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "{") {
			continue
		}
		dispatchClaudeLine(line, parsed, state, sess)
	}
	return sc.Err()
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
	if rec.Type == "prompt_suggestion" {
		state.observeSuggestion(parsed, rec)
		return
	}
	if state.completed && parsed.prediction != PredictionOff {
		return
	}
	state.observeIdentity(rec)
	applyClaudeRecord(rec, parsed, state, sess)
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
	if ev.Usage != nil {
		emitClaudeLiveUsage(ev.Usage, parsed, state)
	}
}

func emitClaudeLiveUsage(usage *claudeUsage, parsed *parsedTurnRequest, state *claudeTurnState) {
	if usage == nil {
		return
	}
	if usage.InputTokens > 0 {
		state.inputTokens = usage.InputTokens
	}
	if usage.OutputTokens > 0 {
		state.outputTokens = usage.OutputTokens
	}
	if usage.CacheReadInputTokens > 0 {
		state.cacheReadTokens = usage.CacheReadInputTokens
	}
	if usage.CacheCreationInputTokens > 0 {
		state.cacheWriteTokens = usage.CacheCreationInputTokens
	}
	if state.inputTokens+state.outputTokens <= 0 {
		return
	}
	ev := state.usageEvent(parsed)
	parsed.sink(ev)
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
		ev := parsed.baseEvent(EventTextDelta)
		ev.Text = clean
		ev.Model = state.model
		parsed.sink(ev)
	case "thinking_delta":
		if delta.Thinking == "" {
			return
		}
		ev := parsed.baseEvent(EventThinkingDelta)
		ev.Text = parsed.scrub(delta.Thinking)
		if state.separateThinking {
			ev.Text = "\n\n" + ev.Text
		}
		state.separateThinking = false
		state.sawThinkingDelta = true
		ev.Model = state.model
		parsed.sink(ev)
	}
}

func handleClaudeAssistant(msg *claudeMessage, parsed *parsedTurnRequest, state *claudeTurnState) {
	if msg == nil {
		return
	}
	if msg.Model != "" {
		state.model = msg.Model
	}
	if msg.Usage != nil {
		emitClaudeLiveUsage(msg.Usage, parsed, state)
	}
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
		ev := parsed.baseEvent(EventTextDelta)
		ev.Text = clean
		ev.Model = state.model
		parsed.sink(ev)
	case "thinking":
		if block.Thinking == "" || state.sawThinkingDelta {
			return
		}
		ev := parsed.baseEvent(EventThinkingDelta)
		ev.Text = parsed.scrub(block.Thinking)
		ev.Model = state.model
		parsed.sink(ev)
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
		errEv := parsed.baseEvent(EventError)
		errEv.ErrMsg = msg
		parsed.sink(errEv)
	}
	parsed.sink(parsed.completedEvent(state.buildResult()))
	state.completed = true
	if parsed.prediction != PredictionOff && state.turnErr == nil && sess.expirePrediction != nil {
		state.predictionTimer = predictionExpiry(sess.expirePrediction)
	}
	sess.closeStdin()
}

func applyClaudeUsage(rec claudeNDJSONRecord, state *claudeTurnState) {
	if rec.Model != "" {
		state.model = rec.Model
	}
	if rec.TotalCostUSD > 0 {
		state.costUSD = rec.TotalCostUSD
	}
	if rec.Usage != nil {
		state.inputTokens = rec.Usage.InputTokens
		state.outputTokens = rec.Usage.OutputTokens
		state.cacheReadTokens = rec.Usage.CacheReadInputTokens
		state.cacheWriteTokens = rec.Usage.CacheCreationInputTokens
	}
	for mName, mu := range rec.ModelUsage {
		if state.model == "" {
			state.model = mName
		}
		if state.costUSD == 0 && mu.CostUSD > 0 {
			state.costUSD = mu.CostUSD
		}
		if state.inputTokens == 0 && state.outputTokens == 0 {
			state.inputTokens = mu.InputTokens
			state.outputTokens = mu.OutputTokens
			state.cacheReadTokens = mu.CacheReadInputTokens
			state.cacheWriteTokens = mu.CacheCreationInputTokens
		}
	}
}

func handleClaudeErrorRecord(rec claudeNDJSONRecord, parsed *parsedTurnRequest, state *claudeTurnState) {
	rawMsg := rec.Result
	errType := ""
	if rec.Error != nil {
		errType = strings.TrimSpace(rec.Error.Type)
		if rec.Error.Message != "" {
			rawMsg = rec.Error.Message
		}
	}
	clean := parsed.scrub(firstNonEmpty(rawMsg, errType, "claude stream error"))
	state.turnErr = classifyErrorWithContext(parsed.toolID, clean, errType)
	ev := parsed.baseEvent(EventError)
	ev.ErrMsg = clean
	parsed.sink(ev)
}

func (s *claudeTurnState) buildResult() TurnResult {
	res := s.structuredTurn.buildResult()
	if s.resultText != "" {
		res.Text = s.resultText
	}
	if res.Text == "" {
		res.Text = s.assistantText.String()
	}
	return res
}

func finalizeClaudeTurn(
	parsed *parsedTurnRequest,
	state *claudeTurnState,
	stderrRing *cappedRing,
	scanErr, waitErr, ctxErr error,
) (TurnResult, error) {
	res := state.buildResult()
	if state.turnErr != nil {
		return res, enrichClaudeTurnError(parsed.toolID, state.turnErr, stderrRing)
	}
	if ctxErr != nil {
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = parsed.scrub(ctxErr.Error())
		parsed.sink(ev)
		return res, ctxErr
	}
	if scanErr != nil {
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = parsed.scrub(scanErr.Error())
		parsed.sink(ev)
		return res, fmt.Errorf("read claude stream: %w", scanErr)
	}
	if waitErr != nil {
		msg := buildProcessExitMessage("claude", waitErr, stderrRing)
		cleanMsg := parsed.scrub(msg)
		ev := parsed.baseEvent(EventError)
		ev.ErrMsg = cleanMsg
		parsed.sink(ev)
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

func buildProcessExitMessage(name string, waitErr error, stderrRing *cappedRing) string {
	stderrText := stderrRing.text()
	if stderrText != "" {
		return fmt.Sprintf("%s exited: %s", name, stderrText)
	}
	return fmt.Sprintf("%s exited: %s", name, waitErr.Error())
}

func enrichClaudeTurnError(toolID string, turnErr error, stderrRing *cappedRing) error {
	if _, ok := IsRateLimitError(turnErr); ok {
		return turnErr
	}
	stderrText := stderrRing.text()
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
