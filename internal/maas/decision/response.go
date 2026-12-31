package decision

import (
	"encoding/json/v2"
	"math"
)

const roundingTolerance = 0.005

type choice struct {
	Type       string   `json:"type"`
	Choice     string   `json:"choice"`
	Confidence *float64 `json:"confidence"`
}

type criteriaAnswer struct {
	choice
	Probabilities map[string]*float64 `json:"probabilities"`
}

type namedAnswer struct {
	choice
	Name          string `json:"name"`
	Probabilities []struct {
		Value       string   `json:"value"`
		Probability *float64 `json:"probability"`
	} `json:"probabilities"`
}

func decodeAnswers(provider string, data []byte) (map[string]criteriaAnswer, error) {
	if provider == openAI {
		return decodeNamedAnswers(data)
	}
	var response struct {
		Answers map[string]criteriaAnswer `json:"answers"`
	}
	if json.Unmarshal(data, &response) != nil {
		return nil, errOutput
	}
	return response.Answers, nil
}

func decodeNamedAnswers(data []byte) (map[string]criteriaAnswer, error) {
	var response struct {
		Answers []namedAnswer `json:"answers"`
	}
	if json.Unmarshal(data, &response) != nil {
		return nil, errOutput
	}
	answers := make(map[string]criteriaAnswer, len(response.Answers))
	for _, a := range response.Answers {
		if _, dup := answers[a.Name]; dup {
			return nil, errOutput
		}
		probs := make(map[string]*float64, len(a.Probabilities))
		for _, p := range a.Probabilities {
			if _, dup := probs[p.Value]; dup {
				return nil, errOutput
			}
			probs[p.Value] = p.Probability
		}
		answers[a.Name] = criteriaAnswer{choice: a.choice, Probabilities: probs}
	}
	return answers, nil
}

func (b Batch) decode(provider string, data []byte) (Result, error) {
	answers, err := decodeAnswers(provider, data)
	if err != nil || len(answers) != len(b.Questions) {
		return nil, errOutput
	}
	out := make(Result, len(answers))
	for id, q := range b.Questions {
		answer, err := answers[id].parse(q)
		if err != nil {
			return nil, err
		}
		out[id] = answer
	}
	return out, nil
}

func probability(value *float64) (float64, bool) {
	if value != nil && *value >= 0 && *value <= 1 {
		return *value, true
	}
	return 0, false
}

func (a criteriaAnswer) parse(q Question) (Answer, error) {
	confidence, ok := probability(a.Confidence)
	if a.Type != choiceType || !ok || len(a.Probabilities) != len(q.Choices) {
		return Answer{}, errOutput
	}
	selected, ok := probability(a.Probabilities[a.Choice])
	if !ok {
		return Answer{}, errOutput
	}
	out := Answer{Choice: a.Choice, Confidence: confidence, Probabilities: make(map[string]float64, len(q.Choices))}
	total := 0.0
	for label := range q.Choices {
		prob, ok := probability(a.Probabilities[label])
		if !ok || prob > selected {
			return Answer{}, errOutput
		}
		total += prob
		out.Probabilities[label] = prob
	}
	if math.Abs(total-1) > roundingTolerance {
		return Answer{}, errOutput
	}
	return out, nil
}
