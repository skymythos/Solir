package decision

import (
	"encoding/json/v2"
	"maps"
	"slices"
)

type criteriaQuestion struct {
	Type         string            `json:"type"`
	Instructions string            `json:"instructions"`
	Criteria     map[string]string `json:"criteria"`
}

type namedQuestion struct {
	Name         string   `json:"name"`
	Type         string   `json:"type"`
	Instructions string   `json:"instructions"`
	Choices      []option `json:"choices"`
}

type option struct {
	Value       string `json:"value"`
	Description string `json:"description"`
}

func (b Batch) namedQuestions() []namedQuestion {
	questions := make([]namedQuestion, 0, len(b.Questions))
	for _, id := range slices.Sorted(maps.Keys(b.Questions)) {
		q := b.Questions[id]
		named := namedQuestion{Name: id, Type: choiceType, Instructions: q.Instructions}
		for _, key := range slices.Sorted(maps.Keys(q.Choices)) {
			named.Choices = append(named.Choices, option{Value: key, Description: q.Choices[key]})
		}
		questions = append(questions, named)
	}
	return questions
}

func (b Batch) criteriaQuestions() map[string]criteriaQuestion {
	questions := make(map[string]criteriaQuestion, len(b.Questions))
	for id, q := range b.Questions {
		questions[id] = criteriaQuestion{Type: choiceType, Instructions: q.Instructions, Criteria: q.Choices}
	}
	return questions
}

func (b Batch) encode(provider, model string) (string, []byte, error) {
	payload := map[string]any{"model": model}
	var endpoint string
	switch provider {
	case typeSafe:
		endpoint = typeSafeAPI + "/v1/systemone"
		payload["state"] = b.State
		payload["questions"] = b.criteriaQuestions()
	case google:
		endpoint = googleAPI + "/v1beta/decisions"
		state, err := json.Marshal(b.State, json.Deterministic(true))
		if err != nil {
			return "", nil, errInput
		}
		payload["input"] = string(state)
		payload["questions"] = b.criteriaQuestions()
	case openAI:
		endpoint = openAIAPI + "/v1/decisions"
		content := map[string]any{"type": "input_json", "data": b.State}
		payload["input"] = []any{map[string]any{"role": "user", "content": []any{content}}}
		payload["questions"] = b.namedQuestions()
	default:
		return "", nil, errInput
	}
	body, err := json.Marshal(payload, json.Deterministic(true))
	return endpoint, body, err
}
