package adapters

import (
	"encoding/json"
	"slices"
	"strings"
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

type elicitationChoice struct {
	Value string `json:"const"`
	Title string `json:"title"`
}

type elicitationProperty struct {
	Title       string              `json:"title"`
	Description string              `json:"description"`
	Type        string              `json:"type"`
	Format      string              `json:"format"`
	WriteOnly   bool                `json:"writeOnly"`
	Enum        []string            `json:"enum"`
	OneOf       []elicitationChoice `json:"oneOf"`
	Items       struct {
		Enum  []string            `json:"enum"`
		AnyOf []elicitationChoice `json:"anyOf"`
	} `json:"items"`
}

func (p elicitationProperty) question(key string, scrub func(string) string) UserInputQuestion {
	values, choices := p.Enum, p.OneOf
	multiple := p.Type == "array"
	if multiple {
		values, choices = p.Items.Enum, p.Items.AnyOf
	}
	for _, value := range values {
		choices = append(choices, elicitationChoice{Value: value})
	}
	text := firstNonEmpty(p.Description, p.Title, key)
	options := make([]UserInputOption, 0, len(choices))
	for i := len(choices) - 1; i >= 0; i-- {
		choice := choices[i]
		if choice.Value != "" {
			options = append(options, choice.option(&text, scrub))
		}
	}
	slices.Reverse(options)
	return UserInputQuestion{
		ID: key, Header: scrub(firstNonEmpty(p.Title, key)), Question: scrub(text),
		AllowOther: len(options) == 0, Options: options, MultiSelect: multiple,
		MaskInput: p.WriteOnly || p.Format == "password",
	}
}

func (c elicitationChoice) option(text *string, scrub func(string) string) UserInputOption {
	var description string
	if c.Title != "" && c.Title != c.Value {
		description = c.Title
	}
	i := strings.LastIndex(*text, "\n"+firstNonEmpty(c.Title, c.Value)+": ")
	if i > 0 && !strings.Contains((*text)[i+1:], "\n") {
		_, detail, _ := strings.Cut((*text)[i:], ": ")
		*text = (*text)[:i]
		description = strings.TrimSpace(description + " " + detail)
	}
	return UserInputOption{Label: scrub(c.Value), Description: scrub(description)}
}

func parseElicitationSchemaQuestions(raw json.RawMessage, scrub func(string) string) []UserInputQuestion {
	var schema struct {
		Properties map[string]elicitationProperty `json:"properties"`
		Required   []string                       `json:"required"`
	}
	if json.Unmarshal(raw, &schema) != nil || len(schema.Properties) == 0 {
		return nil
	}
	out := make([]UserInputQuestion, 0, len(schema.Properties))
	for _, key := range schema.Required {
		if prop, ok := schema.Properties[key]; ok {
			out = append(out, prop.question(key, scrub))
			delete(schema.Properties, key)
		}
	}
	keys := make([]string, 0, len(schema.Properties))
	for k := range schema.Properties {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		out = append(out, schema.Properties[k].question(k, scrub))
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
