package plugins

import (
	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	PanelSlotSidebarTab   = "sidebar_tab"
	PanelSlotWorkbenchTab = "workbench_tab"
	PanelSlotSettingsCard = "settings_card"
)

type PluginConfigFieldSpec struct {
	Key            string   `json:"key"`
	LabelKey       string   `json:"labelKey"`
	DescriptionKey string   `json:"descriptionKey,omitempty"`
	Kind           string   `json:"kind"`
	KeychainRef    string   `json:"keychainRef,omitempty"`
	Required       bool     `json:"required,omitempty"`
	DefaultValue   string   `json:"defaultValue,omitempty"`
	Placeholder    string   `json:"placeholder,omitempty"`
	Options        []string `json:"options,omitempty"`
}

type PluginPanelSpec struct {
	ID              string   `json:"id"`
	Title           string   `json:"title"`
	Slot            string   `json:"slot"`
	Summary         string   `json:"summary,omitempty"`
	A2UISurfaceJSON string   `json:"a2uiSurfaceJson,omitempty"`
	Actions         []string `json:"actions,omitempty"`
}

type FileViewer struct {
	ID         string   `json:"id"`
	Title      string   `json:"title"`
	Extensions []string `json:"extensions"`
	Format     string   `json:"format"`
}

type PluginManifest struct {
	Viewers          []FileViewer            `json:"viewers,omitempty"`
	ID               string                  `json:"id"`
	Name             string                  `json:"name"`
	Version          string                  `json:"version"`
	Description      string                  `json:"description,omitempty"`
	Author           string                  `json:"author,omitempty"`
	Capabilities     []string                `json:"capabilities,omitempty"`
	WorkerEntrypoint string                  `json:"workerEntrypoint,omitempty"`
	WorkerSHA256     string                  `json:"workerSha256,omitempty"`
	Panels           []PluginPanelSpec       `json:"panels,omitempty"`
	ConfigSchema     []PluginConfigFieldSpec `json:"configSchema,omitempty"`
	PublisherID      string                  `json:"publisherId,omitempty"`
	IssuedAt         string                  `json:"issuedAt,omitempty"`
}

type SignedBundle struct {
	ManifestJSON  string `json:"manifestJson"`
	Ed25519SigHex string `json:"ed25519SigHex"`
	MLDSA87SigHex string `json:"mlDsa87SigHex"`
	Ed25519PubHex string `json:"ed25519PubHex"`
	MLDSA87PubHex string `json:"mlDsa87PubHex"`
}

type MLDSA87Verifier interface {
	VerifyMLDSA87(pubKey, message, sig []byte) bool
}

type RegistryConfig struct {
	SolirHome       string
	TrustLedger     *auth.TrustLedger
	SandboxDriver   sandbox.Driver
	SandboxLayout   *sandbox.SandboxLayout
	UserHome        string
	MLDSA87Verifier MLDSA87Verifier
}
