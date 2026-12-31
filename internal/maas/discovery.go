package maas

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/SkyMythos-ai/skybot/internal/httpbody"
	"github.com/SkyMythos-ai/skybot/internal/maas/decision"
	"maps"
	"net/http"
	"sort"
	"strings"
)

const modelListResponseLimit = 4 << 20

type rawModelsListResponse struct {
	Data   []rawModelItem `json:"data"`
	Models []rawModelItem `json:"models"`
}

type rawModelItem struct {
	ID                 string          `json:"id"`
	OwnedBy            string          `json:"owned_by"`
	Capabilities       map[string]bool `json:"capabilities"`
	ContextWindow      int             `json:"context_window"`
	ContextLength      int             `json:"context_length"`
	MaxContextLength   int             `json:"max_context_length"`
	MaxOutputTokens    int             `json:"max_output_tokens"`
	MaxTokens          int             `json:"max_tokens"`
	ModalityInput      []string        `json:"modality_input"`
	APIProtocols       []string        `json:"api_protocols"`
	Protocols          []string        `json:"protocols"`
	SupportedAPIs      []string        `json:"supported_apis"`
	SupportedProtocols []string        `json:"supported_protocols"`
	Endpoints          []string        `json:"endpoints"`
}

func shouldRetryXAPIKey(err error, status int, apiKey string) bool {
	return err == nil && (status == http.StatusUnauthorized || status == http.StatusForbidden) && strings.TrimSpace(apiKey) != ""
}

func FetchModels(ctx context.Context, client *http.Client, baseURL, apiKey, gatewayKind string) (string, []MaasModel, error) {
	_, v1URL, err := NormalizeBaseURL(baseURL)
	if err != nil {
		return "", nil, err
	}
	if client == nil {
		return "", nil, errors.New("proxied http client is required")
	}

	status, body, err := doModelsGet(ctx, client, v1URL+"/models", apiKey, false)
	if shouldRetryXAPIKey(err, status, apiKey) {
		status, body, err = doModelsGet(ctx, client, v1URL+"/models", apiKey, true)
	}
	if err != nil {
		return "", nil, fmt.Errorf("request /v1/models failed: %w", err)
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		return "", nil, fmt.Errorf("upstream /v1/models HTTP %d: %s", status, strings.TrimSpace(string(body)))
	}

	var parsed rawModelsListResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", nil, fmt.Errorf("parse /v1/models JSON: %w", err)
	}
	items := pickModelItems(parsed)
	detectedKind, models := parseModelsResponse(items, gatewayKind)
	return detectedKind, models, nil
}

func pickModelItems(parsed rawModelsListResponse) []rawModelItem {
	if len(parsed.Data) == 0 && len(parsed.Models) > 0 {
		return parsed.Models
	}
	return parsed.Data
}

func doModelsGet(ctx context.Context, client *http.Client, urlStr, apiKey string, useXAPIKey bool) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, urlStr, nil)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if key := strings.TrimSpace(apiKey); key != "" {
		if useXAPIKey {
			req.Header.Set("x-api-key", key)
		} else {
			req.Header.Set("Authorization", "Bearer "+key)
		}
	}
	return httpbody.Do(client, req, modelListResponseLimit)
}

func parseModelsResponse(items []rawModelItem, requestedKind string) (string, []MaasModel) {
	hasProtocolSignals := false
	seen := make(map[string]struct{}, len(items))
	models := make([]MaasModel, 0, len(items))

	for _, item := range items {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}

		protocols := extractProtocols(item)
		if decisionOnly(id, protocols) {
			continue
		}
		if hasStructuredProtocolMetadata(item) {
			hasProtocolSignals = true
		}
		if isEmbeddingsOnly(protocols) {
			continue
		}
		models = append(models, toMaasModel(id, item, protocols))
	}

	sort.Slice(models, func(i, j int) bool {
		return strings.ToLower(models[i].ID) < strings.ToLower(models[j].ID)
	})

	detectedKind := resolveGatewayKind(requestedKind, hasProtocolSignals)
	if detectedKind == "generic" {
		for i := range models {
			if len(models[i].Protocols) == 0 {
				models[i].Protocols = []string{ProtoChatCompletions}
			}
		}
	}
	return detectedKind, models
}

func resolveGatewayKind(requestedKind string, hasProtocolSignals bool) string {
	switch strings.TrimSpace(strings.ToLower(requestedKind)) {
	case "apigo":
		return "apigo"
	case "generic":
		return "generic"
	default:
		if hasProtocolSignals {
			return "apigo"
		}
		return "generic"
	}
}

func hasStructuredProtocolMetadata(item rawModelItem) bool {
	owner := strings.ToLower(strings.TrimSpace(item.OwnedBy))
	if owner == "apigo.ai" || strings.Contains(owner, "skymythos") {
		return true
	}
	for _, key := range []string{"responses", "anthropic_messages", "chat_completions", "gemini_generate_content", "embeddings"} {
		if _, exists := item.Capabilities[key]; exists {
			return true
		}
	}
	return len(item.APIProtocols) > 0 || len(item.Protocols) > 0 || len(item.SupportedAPIs) > 0 || len(item.SupportedProtocols) > 0 || len(item.Endpoints) > 0
}

func normalizeProtocolToken(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case ProtoResponses, "responses", "openai-responses", "/v1/responses":
		return ProtoResponses
	case ProtoMessages, "messages", "anthropic", "anthropic-messages", "/v1/messages":
		return ProtoMessages
	case ProtoChatCompletions, "chat", "chat_completions", "openai", "openai-completions", "openai_completions", "/v1/chat/completions":
		return ProtoChatCompletions
	case ProtoGemini, "gemini", "google-generative-ai":
		return ProtoGemini
	case ProtoEmbeddings, "embeddings", "/v1/embeddings":
		return ProtoEmbeddings
	case ProtoDecisions, "openai_decisions", "openai-decisions", "gemini_decisions", "gemini-decisions", "google_decisions",
		"systemone", "typesafe_systemone", "typesafe-systemone", "/v1/systemone", "/v1/decisions", "/v1beta/decisions":
		return ProtoDecisions
	default:
		return strings.TrimSpace(raw)
	}
}

func extractProtocols(item rawModelItem) []string {
	var protos []string
	seen := map[string]struct{}{}
	add := func(raw string) {
		p := normalizeProtocolToken(raw)
		if p == "" {
			return
		}
		if _, ok := seen[p]; !ok {
			seen[p] = struct{}{}
			protos = append(protos, p)
		}
	}

	capMap := []struct {
		capKey string
		proto  string
	}{
		{"responses", ProtoResponses},
		{"anthropic_messages", ProtoMessages},
		{"chat_completions", ProtoChatCompletions},
		{"gemini_generate_content", ProtoGemini},
		{"embeddings", ProtoEmbeddings},
	}
	for _, entry := range capMap {
		if item.Capabilities[entry.capKey] {
			add(entry.proto)
		}
	}
	for key, enabled := range item.Capabilities {
		if enabled && normalizeProtocolToken(key) == ProtoDecisions {
			add(ProtoDecisions)
		}
	}
	for _, list := range [][]string{item.APIProtocols, item.Protocols, item.SupportedAPIs, item.SupportedProtocols, item.Endpoints} {
		for _, p := range list {
			add(p)
		}
	}
	return protos
}

func decisionOnly(id string, protocols []string) bool {
	decisionModel := decision.IsDecisionModel(id)
	for _, protocol := range protocols {
		switch normalizeProtocolToken(protocol) {
		case ProtoDecisions:
			decisionModel = true
		case ProtoResponses, ProtoMessages, ProtoChatCompletions, ProtoGemini:
			return false
		}
	}
	return decisionModel
}

func isEmbeddingsOnly(protocols []string) bool {
	if len(protocols) == 0 {
		return false
	}
	hasEmb := false
	for _, p := range protocols {
		switch p {
		case ProtoEmbeddings:
			hasEmb = true
		case ProtoResponses, ProtoMessages, ProtoChatCompletions, ProtoGemini:
			return false
		}
	}
	return hasEmb
}

func toMaasModel(id string, item rawModelItem, protocols []string) MaasModel {
	vision := item.Capabilities["vision"]
	if !vision {
		for _, mod := range item.ModalityInput {
			if strings.EqualFold(strings.TrimSpace(mod), "image") {
				vision = true
				break
			}
		}
	}
	var caps map[string]bool
	if len(item.Capabilities) > 0 {
		caps = make(map[string]bool, len(item.Capabilities))
		maps.Copy(caps, item.Capabilities)
	}
	ctxWindow := firstPositiveInt(item.ContextWindow, item.ContextLength, item.MaxContextLength)
	maxOut := firstPositiveInt(item.MaxOutputTokens, item.MaxTokens)
	return MaasModel{
		ID:              id,
		OwnedBy:         strings.TrimSpace(item.OwnedBy),
		Protocols:       protocols,
		Capabilities:    caps,
		ContextWindow:   ctxWindow,
		MaxOutputTokens: maxOut,
		ModalityInput:   append([]string(nil), item.ModalityInput...),
		Reasoning:       item.Capabilities["reasoning"],
		Vision:          vision,
	}
}

func firstPositiveInt(vals ...int) int {
	for _, v := range vals {
		if v > 0 {
			return v
		}
	}
	return 0
}

// BuildAutoAssignments classifies models into target CLIs.
// When preserveExisting is true, non-empty existing assignments are retained and filtered to validModels.
func BuildAutoAssignments(detectedKind string, models []MaasModel, existing map[string][]string, preserveExisting bool) map[string][]string {
	if preserveExisting && hasAnyAssignment(existing) {
		return SanitizeAssignments(existing, models)
	}

	out := make(map[string][]string, len(TargetCLIs))
	for _, cli := range TargetCLIs {
		out[cli] = []string{}
	}

	for _, m := range models {
		if decisionOnly(m.ID, m.Protocols) {
			continue
		}
		out["pi"] = append(out["pi"], m.ID)
		if IsDeepSeekModel(m.ID) {
			out["dsh"] = append(out["dsh"], m.ID)
		}
		if detectedKind == "apigo" {
			if m.HasProtocol(ProtoResponses) {
				out["codex"] = append(out["codex"], m.ID)
			}
			if m.HasProtocol(ProtoMessages) {
				out["claude"] = append(out["claude"], m.ID)
			}
		}
	}
	return out
}

func hasAnyAssignment(assignments map[string][]string) bool {
	for _, list := range assignments {
		if len(list) > 0 {
			return true
		}
	}
	return false
}

func cleanAssignedModels(ids []string, validSet map[string]struct{}) []string {
	enforceValid := validSet != nil
	seen := map[string]struct{}{}
	cleaned := []string{}
	for _, id := range ids {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" || !enforceValid && decision.IsDecisionModel(trimmed) {
			continue
		}
		if enforceValid {
			if _, ok := validSet[trimmed]; !ok {
				continue
			}
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		cleaned = append(cleaned, trimmed)
	}
	return cleaned
}

// SanitizeAssignments normalizes, deduplicates, and validates CLI -> model assignments.
func SanitizeAssignments(raw map[string][]string, validModels []MaasModel) map[string][]string {
	var validSet map[string]struct{}
	if validModels != nil {
		validSet = make(map[string]struct{}, len(validModels))
		for _, m := range validModels {
			if !decisionOnly(m.ID, m.Protocols) {
				validSet[m.ID] = struct{}{}
			}
		}
	}
	out := make(map[string][]string, len(TargetCLIs))
	for _, cli := range TargetCLIs {
		out[cli] = cleanAssignedModels(raw[cli], validSet)
	}
	return out
}
