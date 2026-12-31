package decision

import (
	"context"
	"encoding/json/v2"
	"errors"
	"io"
	"math"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

type transport func(*http.Request) (*http.Response, error)

func (fn transport) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func sample() Batch {
	return Batch{State: map[string]any{"subject": "Docs"}, Questions: map[string]Question{
		"q": {Instructions: "Choose one.", Choices: map[string]string{"a": "Continue", "b": "Start fresh"}},
	}}
}

const (
	key      = "test-key"
	criteria = `{"q":{"type":"choice","instructions":"Choose one.","criteria":{"a":"Continue","b":"Start fresh"}}}`
	mapped   = `{"answers":{"q":{"type":"choice","choice":"a","confidence":0.8,"probabilities":{"a":0.9,"b":0.1}}}}`
	named    = `{"answers":[{"name":"q","type":"choice","choice":"a","confidence":0.8,"probabilities":[{"value":"a","probability":0.9},{"value":"b","probability":0.1}]}]}`
)

func TestNativeContracts(t *testing.T) {
	for _, test := range []struct{ base, model, url, request, response string }{
		{typeSafeAPI + "/v1/", "jev-latest", typeSafeAPI + "/v1/systemone", `{"model":"jev-latest","state":{"subject":"Docs"},"questions":` + criteria + `}`, mapped},
		{googleAPI, "gemini-decision-2", googleAPI + "/v1beta/decisions", `{"model":"gemini-decision-2","input":"{\"subject\":\"Docs\"}","questions":` + criteria + `}`, mapped},
		{openAIAPI, "gpt-6-luna", openAIAPI + "/v1/decisions", `{"model":"gpt-6-luna","input":[{"role":"user","content":[{"type":"input_json","data":{"subject":"Docs"}}]}],"questions":[{"type":"choice","name":"q","instructions":"Choose one.","choices":[{"value":"a","description":"Continue"},{"value":"b","description":"Start fresh"}]}]}`, named},
	} {
		t.Run(test.model, func(t *testing.T) {
			calls := 0
			client := &http.Client{Transport: transport(func(req *http.Request) (*http.Response, error) {
				calls++
				checkRequest(t, req, test.url, test.request)
				return reply(http.StatusOK, test.response), nil
			})}
			out, err := Decide(t.Context(), client, test.base, test.model, key, sample())
			want := Result{"q": {Choice: "a", Confidence: 0.8, Probabilities: map[string]float64{"a": 0.9, "b": 0.1}}}
			if err != nil || !reflect.DeepEqual(out, want) || calls != 1 || client.CheckRedirect != nil {
				t.Fatalf("unexpected result %v %v or calls %d", out, err, calls)
			}
		})
	}
}

func checkRequest(t *testing.T, req *http.Request, url, body string) {
	t.Helper()
	if req.Method != http.MethodPost || req.URL.String() != url || req.Header.Get("Content-Type") != "application/json" {
		t.Fatal("unexpected HTTP request")
	}
	bearer, googleKey := "Bearer "+key, ""
	if req.URL.Host == "generativelanguage.googleapis.com" {
		bearer, googleKey = "", key
	}
	if req.Header.Get("Authorization") != bearer || req.Header.Get("x-goog-api-key") != googleKey {
		t.Fatal("incorrect authentication")
	}
	raw, err := io.ReadAll(req.Body)
	var got, want any
	if err != nil || json.Unmarshal(raw, &got) != nil || json.Unmarshal([]byte(body), &want) != nil || !reflect.DeepEqual(got, want) {
		t.Fatal("unexpected request payload")
	}
}

func reply(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}
}

func TestValidateModelAndEndpoint(t *testing.T) {
	for _, test := range []struct{ base, model, provider string }{
		{typeSafeAPI, "jev-1.16.0", typeSafe}, {typeSafeAPI + "/v1", "jev-latest", typeSafe},
		{googleAPI + "/v1beta", "gemini-decision-1", google}, {googleAPI + "/", "gemini-decision-2", google},
		{openAIAPI + "/v1", "gpt-6-luna", openAI},
	} {
		if ValidateModel(test.base, test.model) != nil || Provider(test.base) != test.provider {
			t.Fatal(test)
		}
	}
	for _, url := range []string{"", "http://api.typesafe.ai", "https://api.typesafe.ai:443", "https://api.typesafe.ai.bad.invalid", "https://user@api.typesafe.ai", typeSafeAPI + "?", typeSafeAPI + "#x", typeSafeAPI + "/v1/systemone", googleAPI + "/v1", openAIAPI + "/%76%31", openAIAPI + "//"} {
		if Provider(url) != "" || ValidateModel(url, "jev-latest") == nil {
			t.Fatal("accepted invalid URL")
		}
	}
	for _, model := range []string{"", "jev", "jev-1", "jev-01.2.3", "jev-0.2.3/x", "gpt-6-luna", "gemini-decision-1"} {
		if ValidateModel(typeSafeAPI, model) == nil {
			t.Fatal("accepted invalid model")
		}
	}
}

func TestRejectInvalidInputBeforeNetwork(t *testing.T) {
	client := &http.Client{Transport: transport(func(*http.Request) (*http.Response, error) { t.Fatal("sent invalid input"); return nil, nil })}
	for _, batch := range []Batch{
		{}, {State: sample().State}, {Questions: sample().Questions},
		{State: sample().State, Questions: map[string]Question{"bad id": sample().Questions["q"]}},
		{State: sample().State, Questions: map[string]Question{"q": {Instructions: "pick", Choices: map[string]string{"a": "only"}}}},
		{State: sample().State, Questions: map[string]Question{"q": {Instructions: "pick", Choices: map[string]string{"a": "ok", "b\n": "bad"}}}},
		{State: map[string]any{"n": math.Inf(1)}, Questions: sample().Questions},
		{State: map[string]any{"text": strings.Repeat("x", maxPayload)}, Questions: sample().Questions},
	} {
		if _, err := Decide(t.Context(), client, typeSafeAPI, "jev-latest", key, batch); err == nil {
			t.Fatal("accepted invalid input")
		}
	}
	for _, badKey := range []string{"", "  ", "x\n"} {
		if _, err := Decide(t.Context(), client, typeSafeAPI, "jev-latest", badKey, sample()); err == nil {
			t.Fatal("invalid credentials")
		}
	}
	if _, err := Decide(t.Context(), nil, typeSafeAPI, "jev-latest", key, sample()); err == nil {
		t.Fatal("accepted missing client")
	}
}

func TestNeverForwardOrLeak(t *testing.T) {
	for _, code := range []int{http.StatusTemporaryRedirect, http.StatusUnauthorized, http.StatusBadRequest, http.StatusOK, 0} {
		calls := 0
		client := &http.Client{Transport: transport(func(*http.Request) (*http.Response, error) {
			calls++
			if code == 0 {
				return nil, errors.New(key)
			}
			res := reply(code, key)
			if code == http.StatusOK {
				res = reply(code, mapped+strings.Repeat(" ", maxPayload))
			}
			res.Header.Set("Location", "https://other.invalid/")
			return res, nil
		})}
		_, err := Decide(t.Context(), client, googleAPI, "gemini-decision-1", key, sample())
		if calls != 1 || err == nil || strings.Contains(err.Error(), key) {
			t.Fatal("redirect, sensitive error or oversized response")
		}
	}
}

func TestCanceledRequest(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	client := &http.Client{Transport: transport(func(req *http.Request) (*http.Response, error) {
		if req.Context().Err() != nil {
			t.Fatal("dispatched after cancellation")
		}
		cancel()
		return nil, req.Context().Err()
	})}
	for range 2 {
		if _, err := Decide(ctx, client, openAIAPI, "gpt-6-luna", key, sample()); !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	}
}
