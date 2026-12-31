package models

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"

	"github.com/SkyMythos-ai/skybot/internal/plugins/github"
)

type scenarioTransport func(*http.Request) (*http.Response, error)

func (f scenarioTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	defer func() { _ = r.Body.Close() }()
	return f(r)
}

func testExecutor(transport scenarioTransport) *Executor {
	return &Executor{
		Client:  &http.Client{Transport: transport},
		Current: func(r Request) bool { return r.Credential == 1 },
		Key:     func(id string) (string, uint64) { return "fixture-" + id, 1 },
		BindContext: func(ctx context.Context, _ Request) (context.Context, context.CancelFunc) {
			return context.WithCancel(ctx)
		},
	}
}

func decisionReply(payload string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(payload))}
}

func TestDecisionMixedServices(t *testing.T) {
	const google = "https://generativelanguage.googleapis.com"
	const openAI = "https://api.openai.com"
	const jev = "https://api.typesafe.ai"
	providers := Providers{
		"google": {BaseURL: google, Enabled: true},
		"openai": {BaseURL: openAI, Enabled: true},
		"jev":    {BaseURL: jev, Enabled: true},
	}
	settings := Preferences{}.With("", Policy{
		ThreadRouting:  {Shadow, "jev", "jev-latest"},
		PRReview:       {Shadow, "jev", "jev-latest"},
		ContextRanking: {Active, "openai", "gpt-6-luna"},
		Complexity:     {Active, "google", "gemini-decision-1"},
	}).With("docs", Policy{
		ThreadRouting: {Active, "google", "gemini-decision-2"},
		PRReview:      {Active, "openai", "gpt-6-luna"},
		Complexity:    {Off, "", ""},
	})
	if err := settings.Validate(providers, func(id string) bool { return id == "docs" }); err != nil {
		t.Fatal(err)
	}
	request := func(project, scenario string) Request {
		return settings.Request(project, scenario, providers, func(string) uint64 { return 1 })
	}
	if request("docs", Complexity).Mode != "" || request("other", ThreadRouting).Mode != Shadow || request("other", PRReview).Provider != "jev" {
		t.Fatal("incorrect project overrides")
	}
	calls := 0
	e := testExecutor(func(req *http.Request) (*http.Response, error) {
		calls++
		b, err := io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
		if strings.Contains(string(b), "private-id") {
			t.Error("internal thread identity was forwarded")
		}
		if req.URL.String() == google+"/v1beta/decisions" && req.Header.Get("x-goog-api-key") == "fixture-google" {
			return decisionReply(googleReply(string(b))), nil
		}
		if req.URL.String() == openAI+"/v1/decisions" && req.Header.Get("Authorization") == "Bearer fixture-openai" {
			return decisionReply(openAIReply(string(b))), nil
		}
		t.Error("scenario used a different service or credential")
		return nil, io.ErrUnexpectedEOF
	})
	input := NewThreadInput("private-id", "run", "rev", "Continue the docs check", []ThreadChoice{{ID: "private-id-child", Title: "Check docs"}})
	ev, target := e.ChooseThread(t.Context(), request("docs", ThreadRouting), input)
	if target.ID != "private-id-child" || ev.Status != StatusWouldReuse {
		t.Fatalf("unexpected target %q, %s", target.ID, ev.Status)
	}
	review := github.RepairCandidate{Kind: github.RepairReview, Text: "Fix the missing link"}
	ev, ok := e.Review(t.Context(), request("docs", PRReview), review, func(text string, _ int) string { return text })
	if !ok || ev.Status != StatusWouldRepair {
		t.Fatalf("review %s", ev.Status)
	}
	_, hint := e.ClassifyHint(t.Context(), request("docs", ContextRanking), ContextHint("Check the docs", []string{"docs.md"}))
	if !strings.Contains(hint, "docs.md") {
		t.Fatal("lost inherited context selection")
	}
	_, hint = e.ClassifyHint(t.Context(), request("other", Complexity), ComplexityHint("Assess this project"))
	if !strings.Contains(hint, "reasoning") || calls != 4 {
		t.Fatalf("lost model preference or repeated a call, requests %d", calls)
	}
}

func googleReply(body string) string {
	if strings.Contains(body, "gemini-decision-1") {
		return `{"answers":{"hint":{"type":"choice","confidence":1,"choice":"complex","probabilities":{"complex":1,"standard":0,"uncertain":0}}}}`
	}
	return `{"answers":{"intent":{"type":"choice","confidence":1,"choice":"continue","probabilities":{"continue":1,"plan":0,"uncertain":0}},"target":{"type":"choice","confidence":1,"choice":"t1","probabilities":{"t1":1,"none":0}}}}`
}

func openAIReply(body string) string {
	if strings.Contains(body, `"name":"review"`) {
		return `{"answers":[{"name":"review","type":"choice","choice":"repair","confidence":1,"probabilities":[{"value":"discussion","probability":0},{"value":"uncertain","probability":0},{"value":"repair","probability":1}]}]}`
	}
	return `{"answers":[{"name":"hint","type":"choice","choice":"c1","confidence":1,"probabilities":[{"value":"none","probability":0},{"value":"c1","probability":1}]}]}`
}

func TestDecisionShadowReturnsBeforeNetworkAndReleasesSlots(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		entered := make(chan struct{}, decisionParallelism+1)
		e := testExecutor(func(req *http.Request) (*http.Response, error) {
			entered <- struct{}{}
			<-req.Context().Done()
			return nil, req.Context().Err()
		})
		r := Request{Mode: Shadow, Model: "gemini-decision-2", Provider: "google", Scenario: ThreadRouting, Credential: 1, endpoint: "https://generativelanguage.googleapis.com"}
		input := NewThreadInput("p", "run", "v", "continue", []ThreadChoice{{ID: "child", Title: "Docs"}})
		start := func(f func()) { go f() }
		for i := range decisionParallelism {
			input.Run = string(rune('a' + i))
			complete := e.ShadowRouting(ctx, start, r, input)
			<-entered
			e.Dispatched(input.Run, "child", true)
			complete(true)
		}
		ev, c := e.ChooseThread(ctx, r, input)
		if ev.Status != StatusSaturated || c.ID != "" || len(entered) != 0 || len(e.Snapshot()) != 0 {
			t.Fatal("saturated request blocked, ran or published an early comparison")
		}
		cancel()
		synctest.Wait()
		stats := e.Snapshot()
		if e.pending.Load() != 0 || len(stats) != 1 || stats[0].Compared != 0 || stats[0].Failed != decisionParallelism || stats[0].LastStatus != StatusInterrupted {
			t.Fatalf("unexpected cancellation evidence %v", stats)
		}
		e.comparisons.Range(func(_, _ any) bool { t.Error("completed comparison retained"); return false })
	})
}
