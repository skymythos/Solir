package maas

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func mockHandlerClient(handler http.Handler) *http.Client {
	return &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			return rec.Result(), nil
		}),
	}
}

func TestNormalizeBaseURL(t *testing.T) {
	cases := []struct {
		in       string
		wantRoot string
		wantV1   string
		wantErr  bool
	}{
		{"https://maas.example.com", "https://maas.example.com", "https://maas.example.com/v1", false},
		{"https://maas.example.com/", "https://maas.example.com", "https://maas.example.com/v1", false},
		{"https://maas.example.com/v1", "https://maas.example.com", "https://maas.example.com/v1", false},
		{"https://maas.example.com/v1/", "https://maas.example.com", "https://maas.example.com/v1", false},
		{"http://127.0.0.1:8080/gw/v1/", "", "", true},
		{"http://localhost:8080/v1", "", "", true},
		{"http://[::1]:8080/v1", "", "", true},
		{"http://169.254.169.254/latest/meta-data", "", "", true},
		{"http://metadata.google.internal/v1", "", "", true},
		{"http://10.0.0.5/v1", "", "", true},
		{"http://192.168.1.10/v1", "", "", true},
		{"http://172.16.0.1/v1", "", "", true},
		{"https://user:pass@maas.example.com/v1", "", "", true},
		{"", "", "", true},
		{"ftp://example.com", "", "", true},
	}

	for _, tc := range cases {
		root, v1, err := NormalizeBaseURL(tc.in)
		if (err != nil) != tc.wantErr {
			t.Fatalf("NormalizeBaseURL(%q) err=%v, wantErr=%v", tc.in, err, tc.wantErr)
		}
		if root != tc.wantRoot || v1 != tc.wantV1 {
			t.Fatalf("NormalizeBaseURL(%q) = (%q, %q), want (%q, %q)", tc.in, root, v1, tc.wantRoot, tc.wantV1)
		}
	}
}

func TestFetchModelsRequiresProxiedClient(t *testing.T) {
	if _, _, err := FetchModels(context.Background(), nil, "https://maas.example.com", "sk-test", "auto"); err == nil {
		t.Fatal("expected FetchModels to reject nil http client")
	}
}

func TestFetchModelsAndAutoClassification_APIGO(t *testing.T) {
	var seenAuth string
	client := mockHandlerClient(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		seenAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"object": "list",
			"data": [
				{
					"id": "gpt-5.4",
					"owned_by": "apigo.ai",
					"capabilities": {"responses": true, "chat_completions": true, "anthropic_messages": false, "vision": true, "reasoning": true},
					"context_window": 400000,
					"max_output_tokens": 128000,
					"modality_input": ["text", "image"]
				},
				{
					"id": "claude-sonnet-4-6",
					"owned_by": "apigo.ai",
					"capabilities": {"responses": false, "chat_completions": true, "anthropic_messages": true, "reasoning": true},
					"context_window": 200000,
					"max_output_tokens": 64000
				},
				{
					"id": "deepseek-v4-pro",
					"owned_by": "apigo.ai",
					"capabilities": {"responses": false, "chat_completions": true, "anthropic_messages": true},
					"context_window": 1048576,
					"max_output_tokens": 256000
				},
				{
					"id": "text-embedding-3-large",
					"owned_by": "apigo.ai",
					"capabilities": {"embeddings": true}
				}
			]
		}`))
	}))

	kind, models, err := FetchModels(context.Background(), client, "https://maas.example.com/v1", "sk-test-123", "auto")
	if err != nil {
		t.Fatalf("FetchModels error: %v", err)
	}
	if seenAuth != "Bearer sk-test-123" {
		t.Fatalf("expected Bearer auth header, got %q", seenAuth)
	}
	if kind != "apigo" {
		t.Fatalf("expected detectedKind=apigo, got %q", kind)
	}
	if len(models) != 3 {
		t.Fatalf("expected 3 non-embedding models, got %d", len(models))
	}

	assigned := BuildAutoAssignments(kind, models, nil, false)
	wantCodex := []string{"gpt-5.4"}
	wantClaude := []string{"claude-sonnet-4-6", "deepseek-v4-pro"}
	wantDsh := []string{"deepseek-v4-pro"}
	wantPi := []string{"claude-sonnet-4-6", "deepseek-v4-pro", "gpt-5.4"}

	if !reflect.DeepEqual(assigned["codex"], wantCodex) {
		t.Fatalf("codex = %v, want %v", assigned["codex"], wantCodex)
	}
	if !reflect.DeepEqual(assigned["claude"], wantClaude) {
		t.Fatalf("claude = %v, want %v", assigned["claude"], wantClaude)
	}
	if !reflect.DeepEqual(assigned["dsh"], wantDsh) {
		t.Fatalf("dsh = %v, want %v", assigned["dsh"], wantDsh)
	}
	if !reflect.DeepEqual(assigned["pi"], wantPi) {
		t.Fatalf("pi = %v, want %v", assigned["pi"], wantPi)
	}

}

func TestFetchModelsAndManualPreservation_Generic(t *testing.T) {
	client := mockHandlerClient(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"object": "list",
			"data": [
				{"id": "qwen3-coder", "owned_by": "vllm"},
				{"id": "deepseek-chat", "owned_by": "deepseek"}
			]
		}`))
	}))

	kind, models, err := FetchModels(context.Background(), client, "https://maas.example.com", "sk-gen", "auto")
	if err != nil {
		t.Fatalf("FetchModels error: %v", err)
	}
	if kind != "generic" {
		t.Fatalf("expected generic, got %q", kind)
	}
	assigned := BuildAutoAssignments(kind, models, nil, false)
	if len(assigned["codex"]) != 0 || len(assigned["claude"]) != 0 {
		t.Fatalf("expected empty codex/claude on generic auto-assign, got %+v", assigned)
	}
	if !reflect.DeepEqual(assigned["dsh"], []string{"deepseek-chat"}) {
		t.Fatalf("expected deepseek-chat in dsh, got %v", assigned["dsh"])
	}
	if !reflect.DeepEqual(assigned["pi"], []string{"deepseek-chat", "qwen3-coder"}) {
		t.Fatalf("expected all models in pi, got %v", assigned["pi"])
	}

	manual := map[string][]string{
		"codex": {"qwen3-coder", "removed-model"},
		"pi":    {"qwen3-coder"},
	}
	preserved := BuildAutoAssignments(kind, models, manual, true)
	if !reflect.DeepEqual(preserved["codex"], []string{"qwen3-coder"}) {
		t.Fatalf("expected preserved codex [qwen3-coder], got %v", preserved["codex"])
	}
}

func TestFetchModels_SkyMythosProtocolsAndXAPIKeyRetry(t *testing.T) {
	client := mockHandlerClient(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-api-key") != "sk-sky-999" {
			http.Error(w, "missing x-api-key", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"models": [
				{
					"id": "gpt-5.4-codex",
					"owned_by": "skymythos",
					"supported_apis": ["/v1/responses", "chat"],
					"context_length": 256000,
					"max_tokens": 32000
				},
				{
					"id": "claude-sonnet-5",
					"owned_by": "skymythos",
					"endpoints": ["/v1/messages"],
					"context_length": 200000
				}
			]
		}`))
	}))

	kind, models, err := FetchModels(context.Background(), client, "https://maas.example.com", "sk-sky-999", "auto")
	if err != nil {
		t.Fatalf("FetchModels error: %v", err)
	}
	if kind != "apigo" {
		t.Fatalf("expected structured protocol gateway detection (apigo), got %q", kind)
	}
	if len(models) != 2 {
		t.Fatalf("expected 2 models, got %d", len(models))
	}
	if models[0].ContextWindow != 200000 || !models[0].HasProtocol(ProtoMessages) {
		t.Fatalf("unexpected claude-sonnet-5 model: %+v", models[0])
	}
	if models[1].ContextWindow != 256000 || models[1].MaxOutputTokens != 32000 || !models[1].HasProtocol(ProtoResponses) {
		t.Fatalf("unexpected gpt-5.4-codex model: %+v", models[1])
	}
}

func TestAssignmentsDistinguishUnknownAndEmptyCatalogs(t *testing.T) {
	raw := map[string][]string{"codex": {" ordinary ", "gpt-6-luna", "ordinary"}}
	if got := SanitizeAssignments(raw, nil)["codex"]; !reflect.DeepEqual(got, []string{"ordinary"}) {
		t.Fatalf("unknown catalog lost a chat assignment or allowed a decision model: %v", got)
	}
	if got := SanitizeAssignments(raw, []MaasModel{})["codex"]; got == nil || len(got) != 0 {
		t.Fatalf("expected an explicitly empty model list, got %#v", got)
	}
}

func TestDecisionDiscoveryAndPreservedAssignments(t *testing.T) {
	input := []rawModelItem{
		{ID: "jev-latest"},
		{ID: "gpt-6-luna"},
		{ID: "gemini-decision-1"},
		{ID: "private-route", Endpoints: []string{"/v1/systemone"}},
		{ID: "private-route-b", Capabilities: map[string]bool{"decisions": true}},
		{ID: "private-route-c", SupportedAPIs: []string{"/v1beta/decisions"}},
	}
	kind, models := parseModelsResponse(input, "auto")
	if len(models) != 0 || kind != "generic" {
		t.Fatal("decision-only catalog offered for chat")
	}
	assign := map[string][]string{"pi": {"gpt-6-luna", "private-route"}}
	if got := BuildAutoAssignments(kind, models, assign, true); len(got["pi"]) != 0 {
		t.Fatal(got)
	}
	input = append(input, rawModelItem{ID: "ordinary"}, rawModelItem{ID: "hybrid", Protocols: []string{ProtoResponses, ProtoDecisions}})
	_, models = parseModelsResponse(input, "apigo")
	if len(models) != 2 || models[0].ID != "hybrid" || models[1].ID != "ordinary" {
		t.Fatal(models)
	}
	models = append(models, MaasModel{ID: "deepseek-decision-only", Protocols: []string{"openai_decisions"}})
	for _, preserve := range []bool{true, false} {
		old := map[string][]string{"pi": {"hybrid", "ordinary", "deepseek-decision-only"}, "codex": {"hybrid", "deepseek-decision-only"}, "dsh": {"deepseek-decision-only"}}
		got := BuildAutoAssignments("apigo", models, old, preserve)
		if !reflect.DeepEqual(got["pi"], []string{"hybrid", "ordinary"}) || !reflect.DeepEqual(got["codex"], []string{"hybrid"}) || len(got["dsh"]) != 0 {
			t.Fatal(got)
		}
	}
}
