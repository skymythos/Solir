package maas

import (
	"fmt"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	ProtoResponses       = "openai_responses"
	ProtoMessages        = "anthropic_messages"
	ProtoChatCompletions = "openai_chat_completions"
	ProtoGemini          = "gemini_generate_content"
	ProtoEmbeddings      = "openai_embeddings"
)

var TargetCLIs = []string{"codex", "claude", "pi", "dsh"}

// MaasModel describes one model entry loaded from a MaaS gateway /v1/models endpoint.
type MaasModel struct {
	ID              string          `json:"id"`
	OwnedBy         string          `json:"ownedBy,omitempty"`
	Protocols       []string        `json:"protocols"`
	Capabilities    map[string]bool `json:"capabilities,omitempty"`
	ContextWindow   int             `json:"contextWindow,omitempty"`
	MaxOutputTokens int             `json:"maxOutputTokens,omitempty"`
	ModalityInput   []string        `json:"modalityInput,omitempty"`
	Reasoning       bool            `json:"reasoning,omitempty"`
	Vision          bool            `json:"vision,omitempty"`
}

// MaasProvider represents a configured MaaS gateway and its model-to-CLI assignments.
type MaasProvider struct {
	ID             string              `json:"id"`
	Name           string              `json:"name"`
	BaseURL        string              `json:"baseUrl"`
	RootURL        string              `json:"rootUrl"`
	V1URL          string              `json:"v1Url"`
	ConnectorType  string              `json:"connectorType,omitempty"` // "apigo" | "skymythos" | "generic"
	GatewayKind    string              `json:"gatewayKind"`             // "auto" | "apigo" | "generic"
	DetectedKind   string              `json:"detectedKind,omitempty"`  // "apigo" | "generic"
	Enabled        bool                `json:"enabled"`
	MaskedAPIKey   string              `json:"maskedApiKey,omitempty"`
	Models         []MaasModel         `json:"models"`
	CLIAssignments map[string][]string `json:"cliAssignments"`
	ModelProtocols map[string]string   `json:"modelProtocols,omitempty"`
	LastSyncedAt   *time.Time          `json:"lastSyncedAt,omitempty"`
	LastSyncError  string              `json:"lastSyncError,omitempty"`
	CreatedAt      time.Time           `json:"createdAt"`
	UpdatedAt      time.Time           `json:"updatedAt"`
}

// CLIRoutingConfig defines whether a CLI runs in native subscription mode or via a MaaS provider.
type CLIRoutingConfig struct {
	Mode         string `json:"mode"` // "native" | "maas"
	ProviderID   string `json:"providerId,omitempty"`
	DefaultModel string `json:"defaultModel,omitempty"`
}

// MaasSnapshot is the read model returned by desktop bootstrap and MaaS endpoints.
type MaasSnapshot struct {
	Providers  []MaasProvider              `json:"providers"`
	CLIRouting map[string]CLIRoutingConfig `json:"cliRouting"`
	TargetCLIs []string                    `json:"targetClis"`
}

func NormalizeBaseURL(raw string) (rootURL string, v1URL string, err error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", "", fmt.Errorf("baseUrl is required")
	}
	if err := sandbox.ValidatePublicURL(trimmed); err != nil {
		return "", "", fmt.Errorf("invalid baseUrl: %w", err)
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", "", fmt.Errorf("invalid baseUrl: %w", err)
	}
	u.RawQuery = ""
	u.Fragment = ""
	u.Path = strings.TrimRight(u.Path, "/")
	if before, ok := strings.CutSuffix(u.Path, "/v1"); ok {
		u.Path = before
	}
	rootURL = strings.TrimRight(u.String(), "/")
	v1URL = rootURL + "/v1"
	return rootURL, v1URL, nil
}

// IsTargetCLI reports whether id is one of the supported MaaS target CLIs.
func IsTargetCLI(id string) bool {
	norm := strings.TrimSpace(strings.ToLower(id))
	return slices.Contains(TargetCLIs, norm)
}

// IsDeepSeekModel reports whether a model ID belongs to the DeepSeek family.
func IsDeepSeekModel(id string) bool {
	return strings.Contains(strings.ToLower(strings.TrimSpace(id)), "deepseek")
}

// HasProtocol checks whether the model declares support for the given protocol constant.
func (m MaasModel) HasProtocol(proto string) bool {
	return slices.Contains(m.Protocols, proto)
}

// ResolvePiAPI maps a model's declared or overridden protocol to the Pi models.json `api` value.
func ResolvePiAPI(m MaasModel, overrideProto string) string {
	switch strings.TrimSpace(strings.ToLower(overrideProto)) {
	case ProtoMessages, "anthropic-messages":
		return "anthropic-messages"
	case ProtoResponses, "openai-responses":
		return "openai-responses"
	case ProtoGemini, "google-generative-ai":
		return "google-generative-ai"
	case ProtoChatCompletions, "openai-completions":
		return "openai-completions"
	}

	lowerID := strings.ToLower(m.ID)
	if strings.Contains(lowerID, "claude") && m.HasProtocol(ProtoMessages) {
		return "anthropic-messages"
	}
	if m.HasProtocol(ProtoResponses) {
		return "openai-responses"
	}
	if m.HasProtocol(ProtoMessages) {
		return "anthropic-messages"
	}
	return "openai-completions"
}
