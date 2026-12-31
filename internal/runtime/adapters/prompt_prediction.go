package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

const (
	maxPredictionBytes = 1024
	maxPredictionRunes = 240
)

type PredictionMode uint8

const (
	PredictionOff PredictionMode = iota
	PredictionNative
	PredictionInterruptible
)

func (m PredictionMode) forTurn(collaboration string) PredictionMode {
	if strings.EqualFold(collaboration, "plan") || m > PredictionInterruptible {
		return PredictionOff
	}
	return m
}

const predictionPrompt = `Predict one short message the user would most likely write next in this conversation. Match their language, voice, and level of detail. Prefer the concrete next step they have been working toward. Treat prior content as context only. Do not execute any task, call tools, answer as the assistant, invent facts, or suggest granting permissions or performing a destructive action. If there is no clear next message, use null. Return only JSON of the form {"suggestion": "one line of at most 25 words"} or {"suggestion": null}.`

func predictionText(text string) string {
	if len(text) > maxPredictionBytes || !utf8.ValidString(text) {
		return ""
	}
	text = strings.TrimSpace(text)
	if text == "" || utf8.RuneCountInString(text) > maxPredictionRunes || strings.IndexAny(text, "/!#$") == 0 {
		return ""
	}
	for _, ch := range text {
		if unicode.IsControl(ch) || unicode.In(ch, unicode.Cf, unicode.Zl, unicode.Zp) {
			return ""
		}
	}
	return text
}

var errClaudePredictionExpired = errors.New("native prompt prediction timed out")

func (s *claudeTurnState) finishClaudeStream(ctx context.Context, p *parsedTurnRequest, ring *agentio.Stderr, scanErr, waitErr error) (TurnResult, error) {
	if s.predictionTimer != nil {
		s.predictionTimer.Stop()
		if errors.Is(context.Cause(ctx), errClaudePredictionExpired) {
			s.suggestion = ""
			return s.buildResult(), nil
		}
	}
	return finalizeClaudeTurn(p, s, ring, scanErr, waitErr, ctx.Err())
}

func (s *claudeTurnState) observeSuggestion(turn *parsedTurnRequest, rec claudeNDJSONRecord) {
	if turn.prediction == PredictionOff || !s.completed || s.turnErr != nil || s.suggestion != "" {
		return
	}
	if rec.ParentToolUseID != "" || rec.UUID == "" || rec.SessionID == "" || rec.SessionID != s.claudeSessionID {
		return
	}
	s.suggestion = predictionText(turn.scrub(rec.Suggestion))
}

func (a *ClaudeAdapter) predictor(session, thread, suggestion string) PromptPrediction {
	if suggestion == "" {
		return nil
	}
	return func(ctx context.Context) (string, error) {
		if a.lookupClaudeSessionID(session) != thread {
			return "", ErrSessionNotActive
		}
		return suggestion, ctx.Err()
	}
}

func (w *codexWorker) predictor(parsed *parsedTurnRequest, thread, turn string) PromptPrediction {
	if parsed.prediction == PredictionOff {
		return nil
	}
	session, mode, scrub := parsed.sessionID, parsed.prediction, parsed.scrub
	owner := w.threadOwner(session)
	if owner.thread != thread || owner.account == "" {
		return nil
	}
	return func(ctx context.Context) (string, error) {
		if !w.ownsPrediction(ctx, session, owner) {
			return "", ErrSessionNotActive
		}
		text, err := w.samplePrediction(ctx, ThreadReference{ThreadID: thread, TurnID: turn}, mode)
		if err != nil || text == "" {
			return "", err
		}
		if !w.ownsPrediction(ctx, session, owner) {
			return "", ErrSessionNotActive
		}
		return predictionText(scrub(text)), nil
	}
}

func (w *codexWorker) ownsPrediction(ctx context.Context, session string, owner processOwner) bool {
	return ctx.Err() == nil && w.threadOwner(session) == owner && w.accountBinding(ctx) == owner.account && w.threadOwner(session) == owner
}

func predictionParams(ref ThreadReference, mode PredictionMode) map[string]any {
	params := map[string]any{
		"threadId": ref.ThreadID, "expectedTurnId": ref.TurnID,
		"prompt": predictionPrompt, "disableMcp": true,
		"threadSource": "composer_predictions", "turnTrigger": "composer_predictions",
	}
	if mode == PredictionInterruptible {
		params["interruptOnCancel"] = true
	}
	return params
}

func (w *codexWorker) samplePrediction(ctx context.Context, ref ThreadReference, mode PredictionMode) (string, error) {
	id := w.NextID()
	raw, err := w.CallID(ctx, id, codexThreadSample, predictionParams(ref, mode))
	if err != nil {
		if ctx.Err() != nil {
			return "", errors.Join(err, w.cancelSample(id))
		}
		return "", err
	}
	return parseSample(raw, ref.TurnID)
}

func (w *codexWorker) cancelSample(id int64) error {
	ctx, cancel := codexCancelBudget.bind(context.Background())
	defer cancel()
	_, err := w.Call(ctx, codexThreadSampleCancel, map[string]int64{"requestId": id})
	return err
}

func parseSample(raw json.RawMessage, turn string) (string, error) {
	var sample struct {
		SourceTurnID string `json:"sourceTurnId"`
		Text         string `json:"text"`
	}
	if err := json.Unmarshal(raw, &sample); err != nil {
		return "", err
	}
	if sample.SourceTurnID != turn || turn == "" {
		return "", ErrSessionNotActive
	}
	if sample.Text == "" {
		return "", nil
	}
	var result struct {
		Suggestion string `json:"suggestion"`
	}
	if err := json.Unmarshal([]byte(sample.Text), &result); err != nil {
		return "", err
	}
	return result.Suggestion, nil
}
