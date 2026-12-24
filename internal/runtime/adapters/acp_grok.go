package adapters

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

const (
	grokAskUser  = "x.ai/ask_user_question"
	grokExitPlan = "x.ai/exit_plan_mode"
	grokElicit   = "x.ai/mcp/elicit"
)

func unwrapGrokRequest(env jsonRPCEnvelope) (jsonRPCEnvelope, bool) {
	method, wrapped := strings.CutPrefix(env.Method, "_")
	if !wrapped || !strings.HasPrefix(method, "x.ai/") {
		return env, true
	}
	var inner struct {
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
	}
	if json.Unmarshal(env.Params, &inner) != nil {
		return env, false
	}
	if inner.Method != "" || inner.Params != nil {
		if inner.Method != method || inner.Params == nil {
			return env, false
		}
		env.Params = inner.Params
	}
	env.Method = method
	return env, true
}

type grokQuestion struct {
	Question    string            `json:"question"`
	MultiSelect bool              `json:"multiSelect"`
	Options     []UserInputOption `json:"options"`
}

func (s *acpActiveSession) askGrokQuestions(env jsonRPCEnvelope, p *parsedTurnRequest) {
	var req struct {
		Questions []grokQuestion `json:"questions"`
	}
	if json.Unmarshal(env.Params, &req) != nil || len(req.Questions) == 0 {
		s.decline(env, "outcome", "cancelled")
		return
	}
	prompt := &UserInputPrompt{}
	seen := map[string]bool{}
	for i, q := range req.Questions {
		if strings.TrimSpace(q.Question) == "" || seen[q.Question] {
			s.decline(env, "outcome", "cancelled")
			return
		}
		seen[q.Question] = true
		item := UserInputQuestion{
			ID: fmt.Sprintf("q%d", i), Question: p.scrub(q.Question),
			MultiSelect: q.MultiSelect, AllowOther: true,
		}
		for _, opt := range q.Options {
			item.Options = append(item.Options, UserInputOption{Label: p.scrub(opt.Label), Description: p.scrub(opt.Description)})
		}
		prompt.Questions = append(prompt.Questions, item)
	}
	s.askInput(env, p, prompt, func(answers map[string][]string) any {
		return grokQuestionResult(req.Questions, prompt.Questions, answers)
	})
}

func grokQuestionResult(questions []grokQuestion, items []UserInputQuestion, answers map[string][]string) any {
	selected := make(map[string][]string)
	annotations := make(map[string]map[string]string)
	for i, item := range items {
		values := answers[item.ID]
		if len(values) == 0 {
			continue
		}
		key := questions[i].Question
		choices, notes := grokAnswer(item, values)
		if len(choices) == 0 && notes != "" {
			choices = []string{"Other"}
		}
		if len(choices) > 0 {
			selected[key] = choices
		}
		if notes != "" {
			annotations[key] = map[string]string{"notes": notes}
		}
	}
	if len(selected) == 0 {
		return map[string]string{"outcome": "cancelled"}
	}
	result := map[string]any{"outcome": "accepted", "answers": selected}
	if len(annotations) > 0 {
		result["annotations"] = annotations
	}
	return result
}

func grokAnswer(q UserInputQuestion, values []string) ([]string, string) {
	var choices []string
	var notes string
	for _, v := range values {
		if slices.ContainsFunc(q.Options, func(opt UserInputOption) bool { return opt.Label == v }) {
			choices = append(choices, v)
		} else {
			notes = strings.TrimSpace(v)
		}
		if !q.MultiSelect {
			break
		}
	}
	return choices, notes
}

func (s *acpActiveSession) askGrokExitPlan(env jsonRPCEnvelope, p *parsedTurnRequest) {
	var params struct {
		Plan string `json:"planContent"`
	}
	if json.Unmarshal(env.Params, &params) != nil || strings.TrimSpace(params.Plan) == "" {
		s.decline(env, "outcome", "cancelled")
		return
	}
	prompt := &ApprovalPrompt{Kind: "exit_plan", Target: p.scrub(params.Plan), ImpactScope: "Exit plan mode and start implementation"}
	s.askApproval(env, p, prompt, func(decision string) any {
		outcome := "cancelled"
		if decision == "accept" || decision == "acceptForSession" {
			outcome = "approved"
		}
		return map[string]string{"outcome": outcome}
	})
}
