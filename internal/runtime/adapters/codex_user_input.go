package adapters

import (
	"encoding/json"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

type codexUserInputQuestionPayload struct {
	ID       string            `json:"id"`
	Header   string            `json:"header"`
	Question string            `json:"question"`
	IsOther  bool              `json:"isOther"`
	IsSecret bool              `json:"isSecret"`
	Options  []UserInputOption `json:"options"`
}

type codexUserInputParams struct {
	RequestID string                          `json:"requestId"`
	ItemID    string                          `json:"itemId"`
	Questions []codexUserInputQuestionPayload `json:"questions"`
}

func handleCodexUserInputRequest(env agentio.Envelope, turn *codexActiveTurn, parsed *parsedTurnRequest) {
	var p codexUserInputParams
	if err := json.Unmarshal(env.Params, &p); err != nil || len(p.Questions) == 0 {
		return
	}
	reqID := firstNonEmpty(p.RequestID, p.ItemID, agentio.ID(env.ID))
	turn.recordUserInput(reqID, env.ID)
	questions := make([]UserInputQuestion, 0, len(p.Questions))
	for _, q := range p.Questions {
		questions = append(questions, UserInputQuestion{
			ID:         firstNonEmpty(q.ID, q.Header, "q"),
			Header:     parsed.scrub(q.Header),
			Question:   parsed.scrub(q.Question),
			AllowOther: q.IsOther,
			MaskInput:  q.IsSecret,
			Options:    parsed.scrubOptions(q.Options),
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

func buildCodexCollaborationMode(raw, model, effort string, reset bool) *codexCollaborationMode {
	mode := "plan"
	if !strings.EqualFold(raw, mode) {
		if !reset {
			return nil
		}
		mode = "default"
	}
	return &codexCollaborationMode{Mode: mode, Settings: &codexCollaborationSettings{Model: model, Effort: effort}}
}
