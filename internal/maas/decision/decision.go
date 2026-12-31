package decision

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/httpbody"
)

const (
	typeSafe     = "typesafe"
	google       = "google"
	openAI       = "openai"
	typeSafeAPI  = "https://api.typesafe.ai"
	googleAPI    = "https://generativelanguage.googleapis.com"
	openAIAPI    = "https://api.openai.com"
	choiceType   = "choice"
	maxPayload   = 1 << 20
	maxQuestions = 400
	minChoices   = 2
	maxChoices   = 255
)

var (
	jev        = regexp.MustCompile(`^jev-(latest|(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*))$`)
	questionID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
	optionID   = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{1,128}$`)
	errInput   = errors.New("invalid decision input")
	errOutput  = errors.New("invalid decision response")
)

type Batch struct {
	State     map[string]any
	Questions map[string]Question
}

type Question struct {
	Instructions string
	Choices      map[string]string
}

type Answer struct {
	Choice        string
	Probabilities map[string]float64
	Confidence    float64
}

type Result map[string]Answer

func Provider(baseURL string) string {
	switch strings.TrimSuffix(baseURL, "/") {
	case typeSafeAPI, typeSafeAPI + "/v1":
		return typeSafe
	case googleAPI, googleAPI + "/v1beta":
		return google
	case openAIAPI, openAIAPI + "/v1":
		return openAI
	}
	return ""
}

func modelProvider(model string) string {
	switch model {
	case "gemini-decision-1", "gemini-decision-2":
		return google
	case "gpt-6-luna":
		return openAI
	}
	if jev.MatchString(model) {
		return typeSafe
	}
	return ""
}

func IsDecisionModel(model string) bool {
	return modelProvider(model) != ""
}

func ValidateModel(baseURL, model string) error {
	if provider := Provider(baseURL); provider == "" || provider != modelProvider(model) {
		return errors.New("unsupported decision model or endpoint")
	}
	return nil
}

func (b Batch) valid() bool {
	if len(b.State) == 0 || len(b.Questions) == 0 || len(b.Questions) > maxQuestions {
		return false
	}
	for id, q := range b.Questions {
		if !questionID.MatchString(id) || !q.valid() {
			return false
		}
	}
	return true
}

func (q Question) valid() bool {
	if strings.TrimSpace(q.Instructions) == "" || len(q.Choices) < minChoices || len(q.Choices) > maxChoices {
		return false
	}
	for label, description := range q.Choices {
		if !optionID.MatchString(label) || strings.TrimSpace(description) == "" {
			return false
		}
	}
	return true
}

func Decide(ctx context.Context, client *http.Client, baseURL, model, key string, batch Batch) (Result, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := ValidateModel(baseURL, model); err != nil {
		return nil, err
	}
	if client == nil || client.Transport == nil {
		return nil, errors.New("explicit HTTP transport is required")
	}
	if strings.TrimSpace(key) == "" || strings.ContainsAny(key, "\r\n\x00") || !batch.valid() {
		return nil, errInput
	}
	provider := Provider(baseURL)
	url, body, err := batch.encode(provider, model)
	if err != nil || len(body) > maxPayload {
		return nil, errInput
	}
	response, err := post(ctx, client, url, provider, key, body)
	if err != nil {
		return nil, err
	}
	return batch.decode(provider, response)
}

func post(ctx context.Context, client *http.Client, endpoint, provider, key string, body []byte) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, errInput
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if provider == google {
		req.Header.Set("x-goog-api-key", key)
	} else {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	scoped := *client
	scoped.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	scoped.Jar = nil
	status, response, err := httpbody.Do(&scoped, req, maxPayload)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil || status != http.StatusOK {
		return nil, errors.New("decision service unavailable")
	}
	return response, nil
}
