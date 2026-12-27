package adapters

import (
	"encoding/json"
	"strings"
)

type codexUserInputOptionPayload struct {
	Label       string `json:"label"`
	Description string `json:"description"`
}

type codexUserInputQuestionPayload struct {
	ID       string                        `json:"id"`
	Header   string                        `json:"header"`
	Question string                        `json:"question"`
	IsOther  bool                          `json:"isOther"`
	IsSecret bool                          `json:"isSecret"`
	Options  []codexUserInputOptionPayload `json:"options"`
}

type codexUserInputParams struct {
	RequestID string                          `json:"requestId"`
	ItemID    string                          `json:"itemId"`
	Questions []codexUserInputQuestionPayload `json:"questions"`
}

func handleCodexUserInputRequest(env jsonRPCEnvelope, turn *codexActiveTurn, parsed *parsedTurnRequest) {
	var p codexUserInputParams
	if err := json.Unmarshal(env.Params, &p); err != nil || len(p.Questions) == 0 {
		return
	}
	reqID := firstNonEmpty(p.RequestID, p.ItemID, normalizeRPCID(env.ID))
	turn.recordUserInput(reqID, env.ID)
	questions := make([]UserInputQuestion, 0, len(p.Questions))
	for _, q := range p.Questions {
		opts := make([]UserInputOption, 0, len(q.Options))
		for _, o := range q.Options {
			opts = append(opts, UserInputOption{
				Label:       parsed.scrub(o.Label),
				Description: parsed.scrub(o.Description),
			})
		}
		questions = append(questions, UserInputQuestion{
			ID:         firstNonEmpty(q.ID, q.Header, "q"),
			Header:     parsed.scrub(q.Header),
			Question:   parsed.scrub(q.Question),
			AllowOther: q.IsOther,
			MaskInput:  q.IsSecret,
			Options:    opts,
		})
	}
	ev := parsed.baseEvent(EventUserInputNeeded)
	ev.BlockID = reqID
	ev.UserInput = &UserInputPrompt{
		RequestID: reqID,
		Questions: questions,
	}
	parsed.sink(ev)
}

func buildCodexUserInputResponsePayload(answers map[string][]string) map[string]any {
	wrapped := make(map[string]map[string][]string, len(answers))
	for qID, vals := range answers {
		cleanVals := make([]string, len(vals))
		copy(cleanVals, vals)
		wrapped[qID] = map[string][]string{"answers": cleanVals}
	}
	return map[string]any{"answers": wrapped}
}

func buildCodexCollaborationMode(raw, model string) *codexCollaborationMode {
	mode := strings.ToLower(strings.TrimSpace(raw))
	if mode != "plan" {
		return nil
	}
	var settings *codexCollaborationSettings
	if m := strings.TrimSpace(model); m != "" {
		settings = &codexCollaborationSettings{Model: m}
	}
	return &codexCollaborationMode{
		Mode:     "plan",
		Settings: settings,
	}
}
