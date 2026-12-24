package adapters

import (
	"encoding/json"
	"slices"
)

func elicitationPrompt(reqID, message string, schema json.RawMessage, scrub func(string) string) *UserInputPrompt {
	questions := parseElicitationSchemaQuestions(schema, scrub)
	if len(questions) == 0 {
		questions = []UserInputQuestion{{
			ID:         "response",
			Header:     "Input",
			Question:   scrub(firstNonEmpty(message, "Agent requested input")),
			AllowOther: true,
		}}
	}
	return &UserInputPrompt{
		RequestID: reqID,
		Questions: questions,
	}
}

func parseElicitationSchemaQuestions(raw json.RawMessage, scrub func(string) string) []UserInputQuestion {
	if len(raw) == 0 {
		return nil
	}
	var schema struct {
		Properties map[string]struct {
			Title       string   `json:"title"`
			Description string   `json:"description"`
			Enum        []string `json:"enum"`
		} `json:"properties"`
	}
	if json.Unmarshal(raw, &schema) != nil || len(schema.Properties) == 0 {
		return nil
	}
	keys := make([]string, 0, len(schema.Properties))
	for k := range schema.Properties {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	out := make([]UserInputQuestion, 0, len(keys))
	for _, k := range keys {
		prop := schema.Properties[k]
		opts := make([]UserInputOption, 0, len(prop.Enum))
		for _, val := range prop.Enum {
			opts = append(opts, UserInputOption{Label: scrub(val)})
		}
		out = append(out, UserInputQuestion{
			ID:         k,
			Header:     scrub(firstNonEmpty(prop.Title, k)),
			Question:   scrub(firstNonEmpty(prop.Description, prop.Title, k)),
			AllowOther: len(opts) == 0,
			Options:    opts,
		})
	}
	return out
}

func elicitationContent(answers map[string][]string) map[string]any {
	content := make(map[string]any, len(answers))
	for k, vals := range answers {
		if len(vals) == 1 {
			content[k] = vals[0]
			continue
		}
		content[k] = vals
	}
	return content
}
