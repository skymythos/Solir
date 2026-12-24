package tools

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type ToolSource string

const (
	SourceNone          ToolSource = "none"
	SourceSandbox       ToolSource = "sandbox"
	SourceHost          ToolSource = "host"
	SourceCustomPath    ToolSource = "custom_path"
	SourceDesktopApp    ToolSource = "desktop_app"
	SourceDesktopBridge ToolSource = "desktop_bridge"
)

type InstallMethodKind string

const (
	MethodOfficialBinary InstallMethodKind = "official_binary"
	MethodMise           InstallMethodKind = "mise"
	MethodHomebrew       InstallMethodKind = "homebrew"
	MethodNPM            InstallMethodKind = "npm"
	MethodCargo          InstallMethodKind = "cargo"
)

const (
	UpdateSourceKindNPM           = "npm"
	UpdateSourceKindGitHubRelease = "github_release"
	UpdateSourceKindURL           = "url"
)

type UpdateSource struct {
	Kind            string `json:"kind"`
	PackageOrRepo   string `json:"packageOrRepo"`
	ReleaseNotesURL string `json:"releaseNotesUrl"`
}

type InstallMethod struct {
	Kind      InstallMethodKind `json:"kind"`
	Label     string            `json:"label"`
	Command   string            `json:"command"`
	Available bool              `json:"available"`
}

type ToolSpec struct {
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	BinName        string          `json:"binName"`
	CapabilityTier string          `json:"capabilityTier"`
	VersionArgs    []string        `json:"versionArgs"`
	LoginHint      string          `json:"loginHint"`
	AuthFiles      []string        `json:"authFiles"`
	Methods        []InstallMethod `json:"methods"`
	UpdateSource   UpdateSource    `json:"updateSource"`
}

type RuntimeCandidate struct {
	Source         ToolSource `json:"source"`
	OriginLabel    string     `json:"originLabel"`
	BinaryPath     string     `json:"binaryPath"`
	Version        string     `json:"version"`
	CapabilityTier string     `json:"capabilityTier"`
	Runnable       bool       `json:"runnable"`
}

type ToolEntry struct {
	ID              string             `json:"id"`
	Name            string             `json:"name"`
	Installed       bool               `json:"installed"`
	Source          ToolSource         `json:"source"`
	BinaryPath      string             `json:"binaryPath"`
	CustomPath      string             `json:"customPath"`
	Version         string             `json:"version"`
	Authenticated   bool               `json:"authenticated"`
	LoginHint       string             `json:"loginHint"`
	InstallMethods  []InstallMethod    `json:"installMethods"`
	RuntimeOrigin   string             `json:"runtimeOrigin"`
	CapabilityTier  string             `json:"capabilityTier"`
	Candidates      []RuntimeCandidate `json:"candidates"`
	LatestVersion   string             `json:"latestVersion"`
	UpdateAvailable bool               `json:"updateAvailable"`
	ReleaseNotesURL string             `json:"releaseNotesUrl"`
	CheckedAtUnix   int64              `json:"checkedAtUnix"`
	UpgradeMethod   string             `json:"upgradeMethod"`
}

var defaultToolUpdateSources = map[string]UpdateSource{
	"claude": {
		Kind:            UpdateSourceKindNPM,
		PackageOrRepo:   "@anthropic-ai/claude-code",
		ReleaseNotesURL: "https://github.com/anthropics/claude-code/releases",
	},
	"codex": {
		Kind:            UpdateSourceKindNPM,
		PackageOrRepo:   "@openai/codex",
		ReleaseNotesURL: "https://github.com/openai/codex/releases",
	},
	"agy": {
		Kind:            UpdateSourceKindURL,
		PackageOrRepo:   "https://antigravity.google/cli",
		ReleaseNotesURL: "https://antigravity.google/cli",
	},
	"gemini": {
		Kind:            UpdateSourceKindNPM,
		PackageOrRepo:   "@google/gemini-cli",
		ReleaseNotesURL: "https://github.com/google-gemini/gemini-cli/releases",
	},
	"opencode": {
		Kind:            UpdateSourceKindNPM,
		PackageOrRepo:   "opencode-ai",
		ReleaseNotesURL: "https://github.com/sst/opencode/releases",
	},
	"pi": {
		Kind:            UpdateSourceKindNPM,
		PackageOrRepo:   "@mariozechner/pi-coding-agent",
		ReleaseNotesURL: "https://www.npmjs.com/package/@mariozechner/pi-coding-agent",
	},
	"qwen": {
		Kind:            UpdateSourceKindNPM,
		PackageOrRepo:   "@qwen-code/qwen-code",
		ReleaseNotesURL: "https://github.com/QwenLM/qwen-code/releases",
	},
	"grok": {
		Kind:            UpdateSourceKindURL,
		PackageOrRepo:   "https://x.ai/cli",
		ReleaseNotesURL: "https://github.com/xai-org/grok-build",
	},
	"dsh": {
		Kind:            UpdateSourceKindNPM,
		PackageOrRepo:   "@deepseek-ai/dsh",
		ReleaseNotesURL: "https://github.com/deepseek-ai/deepseek-harness/releases",
	},
}

func DefaultRegistrySpecs() []ToolSpec {
	specs := []ToolSpec{
		{
			ID: "claude", Name: "Claude Code", BinName: "claude", CapabilityTier: "tier1_native",
			VersionArgs: []string{"--version"}, LoginHint: "claude auth login",
			AuthFiles: []string{".claude/.credentials.json", ".claude.json"},
			Methods: []InstallMethod{
				{Kind: MethodOfficialBinary, Label: "Official Installer", Command: "curl -fsSL https://claude.ai/install.sh | bash"},
				{Kind: MethodMise, Label: "mise registry", Command: "mise use --global claude@latest"},
				{Kind: MethodNPM, Label: "npm", Command: "npm install -g @anthropic-ai/claude-code"},
			},
		},
		{
			ID: "codex", Name: "OpenAI Codex", BinName: "codex", CapabilityTier: "tier1_native",
			VersionArgs: []string{"--version"}, LoginHint: "codex login",
			AuthFiles: []string{".codex/auth.json"},
			Methods: []InstallMethod{
				{Kind: MethodMise, Label: "mise registry", Command: "mise use --global codex@latest"},
				{Kind: MethodHomebrew, Label: "Homebrew", Command: "brew install --cask codex"},
				{Kind: MethodNPM, Label: "npm", Command: "npm install -g @openai/codex"},
			},
		},
		{
			ID: "agy", Name: "Antigravity", BinName: "agy", CapabilityTier: "tier1_acp",
			VersionArgs: []string{"--version"}, LoginHint: "agy login",
			Methods: []InstallMethod{
				{
					Kind:    MethodOfficialBinary,
					Label:   "Solir Sandbox (Official Antigravity CLI)",
					Command: `rm -f "$SOLIR_SANDBOX_BIN/agy" && curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir "$SOLIR_SANDBOX_BIN"`,
				},
			},
		},
		{
			ID: "qwen", Name: "Qwen Code", BinName: "qwen", CapabilityTier: "tier1_acp",
			VersionArgs: []string{"--version"}, LoginHint: "qwen",
			AuthFiles: []string{".qwen/oauth_creds.json"},
			Methods: []InstallMethod{
				{Kind: MethodNPM, Label: "npm", Command: "npm install -g @qwen-code/qwen-code"},
			},
		},
		{
			ID: "pi", Name: "Pi Coding Agent", BinName: "pi", CapabilityTier: "tier1_acp",
			VersionArgs: []string{"--version"}, LoginHint: "pi auth",
			Methods: []InstallMethod{
				{Kind: MethodNPM, Label: "npm", Command: "npm install -g @mariozechner/pi-coding-agent"},
			},
		},
		{
			ID: "gemini", Name: "Gemini CLI", BinName: "gemini", CapabilityTier: "tier1_acp",
			VersionArgs: []string{"--version"}, LoginHint: "gemini auth login",
			AuthFiles: []string{".gemini/oauth_creds.json"},
			Methods: []InstallMethod{
				{Kind: MethodMise, Label: "mise registry", Command: "mise use --global gemini@latest"},
				{Kind: MethodNPM, Label: "npm", Command: "npm install -g @google/gemini-cli"},
			},
		},
		{
			ID: "opencode", Name: "OpenCode", BinName: "opencode", CapabilityTier: "tier1_acp",
			VersionArgs: []string{"--version"}, LoginHint: "opencode auth login",
			Methods: []InstallMethod{
				{Kind: MethodMise, Label: "mise registry", Command: "mise use --global opencode@latest"},
				{Kind: MethodHomebrew, Label: "Homebrew", Command: "brew install opencode"},
				{Kind: MethodNPM, Label: "npm", Command: "npm install -g opencode-ai"},
			},
		},
		{
			ID: "grok", Name: "Grok Build", BinName: "grok", CapabilityTier: "tier1_acp",
			VersionArgs: []string{"--version"}, LoginHint: "grok login",
			AuthFiles: []string{".grok/auth.json"},
			Methods: []InstallMethod{
				{Kind: MethodOfficialBinary, Label: "Official Installer", Command: `curl -fsSL https://x.ai/cli/install.sh | GROK_BIN_DIR="$SOLIR_SANDBOX_BIN" bash`},
			},
		},
		{
			ID: "dsh", Name: "DeepSeek Harness", BinName: "dsh", CapabilityTier: "tier1_acp",
			VersionArgs: []string{"--version"}, LoginHint: "dsh tui",
			AuthFiles: []string{".dsh/.credentials.yaml"},
			Methods: []InstallMethod{
				{Kind: MethodNPM, Label: "npm", Command: "npm install -g @deepseek-ai/dsh"},
			},
		},
	}
	for i := range specs {
		specs[i].UpdateSource = defaultToolUpdateSources[specs[i].ID]
	}
	return specs
}

type Manager struct {
	mu               sync.RWMutex
	overridePath     string
	userHome         string
	systemAppsDir    string
	policy           *sandbox.PolicyStore
	specs            []ToolSpec
	overrides        map[string]string
	updateMu         sync.RWMutex
	updateCache      map[string]cachedToolUpdate
	HTTPClient       *http.Client
	RegistryBaseURL  string
	GitHubAPIBaseURL string
	UpdateCacheTTL   time.Duration
	nowFunc          func() time.Time
}

func OpenManager(solirHome, userHome string, policy *sandbox.PolicyStore) (*Manager, error) {
	metaDir := filepath.Join(solirHome, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, err
	}
	m := &Manager{
		overridePath:  filepath.Join(metaDir, "tool_overrides.json"),
		userHome:      userHome,
		systemAppsDir: "/Applications",
		policy:        policy,
		specs:         DefaultRegistrySpecs(),
		overrides:     make(map[string]string),
		updateCache:   make(map[string]cachedToolUpdate),
	}
	if raw, err := os.ReadFile(m.overridePath); err == nil {
		if unmarshalErr := json.Unmarshal(raw, &m.overrides); unmarshalErr != nil {
			slog.Debug("tool overrides json invalid, starting empty", "path", m.overridePath, "err", unmarshalErr)
		}
	}
	return m, nil
}

func (m *Manager) SetCustomPath(toolID, customPath string) error {
	id := strings.ToLower(strings.TrimSpace(toolID))
	clean := strings.TrimSpace(customPath)
	m.mu.Lock()
	defer m.mu.Unlock()
	if clean == "" {
		delete(m.overrides, id)
	} else {
		m.overrides[id] = filepath.Clean(clean)
	}
	raw, err := json.MarshalIndent(m.overrides, "", "  ")
	if err != nil {
		return err
	}
	tmp := m.overridePath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, m.overridePath)
}

func (m *Manager) LookupSpec(toolID string) (ToolSpec, bool) {
	id := strings.ToLower(strings.TrimSpace(toolID))
	for _, sp := range m.specs {
		if sp.ID == id {
			return sp, true
		}
	}
	return ToolSpec{}, false
}
