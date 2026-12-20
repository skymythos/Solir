package piruntime

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// RuntimeInfo describes the availability and configuration of the embedded Pi runtime.
type RuntimeInfo struct {
	Available         bool     `json:"available"`
	Bundled           bool     `json:"bundled"`
	NodePath          string   `json:"nodePath,omitempty"`
	PiCLIPath         string   `json:"piCliPath,omitempty"`
	ExtensionPath     string   `json:"extensionPath,omitempty"`
	PromptPath        string   `json:"promptPath,omitempty"`
	Version           string   `json:"version,omitempty"`
	ModelReady        bool     `json:"modelReady"`
	DetectedProviders []string `json:"detectedProviders,omitempty"`
	Message           string   `json:"message"`
}

var providerEnvKeys = []struct {
	Env      string
	Provider string
}{
	{Env: "ANTHROPIC_API_KEY", Provider: "anthropic"},
	{Env: "OPENAI_API_KEY", Provider: "openai"},
	{Env: "GEMINI_API_KEY", Provider: "google"},
	{Env: "GOOGLE_API_KEY", Provider: "google"},
	{Env: "OPENROUTER_API_KEY", Provider: "openrouter"},
	{Env: "DEEPSEEK_API_KEY", Provider: "deepseek"},
	{Env: "DASHSCOPE_API_KEY", Provider: "qwen"},
	{Env: "XAI_API_KEY", Provider: "xai"},
	{Env: "GROQ_API_KEY", Provider: "groq"},
	{Env: "MISTRAL_API_KEY", Provider: "mistral"},
}

// Resolve locates the Node binary, Pi 1.6.1 CLI, SkyBot coordinator extension/prompt, and provider credentials.
func Resolve(ctx context.Context, userHome string, extraEnv map[string]string) RuntimeInfo {
	if userHome == "" {
		userHome, _ = os.UserHomeDir()
	}
	piCLI, runtimeDir, bundled := resolvePiPaths(userHome)
	info := RuntimeInfo{
		NodePath:          resolveNodeBinary(userHome),
		PiCLIPath:         piCLI,
		Bundled:           bundled,
		DetectedProviders: detectConfiguredProviders(userHome, extraEnv),
	}
	info.ModelReady = len(info.DetectedProviders) > 0
	populateRuntimeAssets(&info, runtimeDir)
	finalizeRuntimeAvailability(ctx, &info)
	return info
}

func populateRuntimeAssets(info *RuntimeInfo, runtimeDir string) {
	if runtimeDir != "" {
		if extCand := filepath.Join(runtimeDir, "coordinator-extension.mjs"); fileExists(extCand) {
			info.ExtensionPath = extCand
		}
		if promptCand := filepath.Join(runtimeDir, "coordinator-prompt.md"); fileExists(promptCand) {
			info.PromptPath = promptCand
		}
	}
	if envExt := strings.TrimSpace(os.Getenv("SKYBOT_PI_EXTENSION")); envExt != "" && fileExists(envExt) {
		info.ExtensionPath = envExt
	}
	if envPrompt := strings.TrimSpace(os.Getenv("SKYBOT_PI_PROMPT")); envPrompt != "" && fileExists(envPrompt) {
		info.PromptPath = envPrompt
	}
}

func finalizeRuntimeAvailability(ctx context.Context, info *RuntimeInfo) {
	needsNode := info.PiCLIPath != "" && (strings.HasSuffix(info.PiCLIPath, ".js") || strings.HasSuffix(info.PiCLIPath, ".mjs"))
	if info.PiCLIPath == "" {
		info.Message = "Bundled Pi CLI (@earendil-works/pi-coding-agent) not found"
		return
	}
	if needsNode && info.NodePath == "" {
		info.Message = "Located Pi CLI, but no usable Node.js runtime was found"
		return
	}
	if ver := probePiVersion(ctx, info.NodePath, info.PiCLIPath, needsNode); ver != "" {
		info.Version = ver
	} else {
		info.Version = "1.6.1"
	}
	info.Available = true
	if info.ModelReady {
		info.Message = "Pi " + info.Version + " ready with detected model credentials (" + strings.Join(info.DetectedProviders, ", ") + ")"
		return
	}
	info.Message = "Pi " + info.Version + " runtime ready; configure a model API key in Environment first"
}

type piDirCandidate struct {
	dir     string
	bundled bool
}

func resolvePiPaths(userHome string) (piCLI string, runtimeDir string, bundled bool) {
	if override, dir, ok := resolveEnvOverridePi(); ok {
		return override, dir, false
	}
	dirCandidates := collectPiDirCandidates()
	for _, cand := range dirCandidates {
		cli := filepath.Join(cand.dir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js")
		if fileExists(cli) {
			return cli, cand.dir, cand.bundled
		}
	}
	if cli, extDir, ok := resolveSiblingHarnessPi(dirCandidates); ok {
		return cli, extDir, false
	}
	if userHome != "" {
		if extDir, isBundled := findFirstExtensionDir(dirCandidates); extDir != "" {
			return "", extDir, isBundled
		}
	}
	return "", "", false
}

func resolveEnvOverridePi() (string, string, bool) {
	override := strings.TrimSpace(os.Getenv("SKYBOT_PI_CLI"))
	if override == "" || !fileExists(override) {
		return "", "", false
	}
	dir := filepath.Dir(override)
	if rDir := strings.TrimSpace(os.Getenv("SKYBOT_PI_RUNTIME_DIR")); rDir != "" {
		dir = rDir
	} else if cwd, err := os.Getwd(); err == nil && fileExists(filepath.Join(cwd, "runtime", "pi", "coordinator-extension.mjs")) {
		dir = filepath.Join(cwd, "runtime", "pi")
	}
	return override, dir, true
}

func collectPiDirCandidates() []piDirCandidate {
	var out []piDirCandidate
	if envDir := strings.TrimSpace(os.Getenv("SKYBOT_PI_RUNTIME_DIR")); envDir != "" {
		out = append(out, piDirCandidate{dir: envDir, bundled: true})
	}
	if exePath, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exePath)
		out = append(out,
			piDirCandidate{dir: filepath.Clean(filepath.Join(exeDir, "..", "Resources", "pi-runtime")), bundled: true},
			piDirCandidate{dir: filepath.Clean(filepath.Join(exeDir, "..", "runtime", "pi")), bundled: false},
		)
	}
	if cwd, err := os.Getwd(); err == nil {
		cur := cwd
		for range 4 {
			out = append(out, piDirCandidate{dir: filepath.Join(cur, "runtime", "pi"), bundled: false})
			parent := filepath.Dir(cur)
			if parent == cur {
				break
			}
			cur = parent
		}
	}
	return out
}

func resolveSiblingHarnessPi(dirCandidates []piDirCandidate) (string, string, bool) {
	cwd, err := os.Getwd()
	if err != nil {
		return "", "", false
	}
	cur := cwd
	for range 4 {
		siblingCLI := filepath.Join(cur, "fusion-harness", "libraries", "harness", "agentruntime", "npm", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js")
		if fileExists(siblingCLI) {
			extDir, _ := findFirstExtensionDir(dirCandidates)
			return siblingCLI, extDir, true
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}
	return "", "", false
}

func findFirstExtensionDir(dirCandidates []piDirCandidate) (string, bool) {
	for _, cand := range dirCandidates {
		if fileExists(filepath.Join(cand.dir, "coordinator-extension.mjs")) {
			return cand.dir, cand.bundled
		}
	}
	return "", false
}

func resolveNodeBinary(userHome string) string {
	var candidates []string
	if envNode := strings.TrimSpace(os.Getenv("SKYBOT_NODE_BIN")); envNode != "" {
		candidates = append(candidates, envNode)
	}
	if exePath, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exePath)
		candidates = append(candidates,
			filepath.Clean(filepath.Join(exeDir, "..", "Helpers", "node")),
			filepath.Join(exeDir, "node"),
		)
	}
	if userHome != "" {
		miseMatches, _ := filepath.Glob(filepath.Join(userHome, ".local", "share", "mise", "installs", "node", "*", "bin", "node"))
		sort.Sort(sort.Reverse(sort.StringSlice(miseMatches)))
		candidates = append(candidates, miseMatches...)
		candidates = append(candidates, filepath.Join(userHome, ".local", "share", "mise", "shims", "node"))
	}
	candidates = append(candidates, "/opt/homebrew/bin/node", "/usr/local/bin/node")
	if p, err := exec.LookPath("node"); err == nil {
		candidates = append(candidates, p)
	}

	for _, c := range candidates {
		if executableExists(c) {
			return c
		}
	}
	return ""
}

func probePiVersion(ctx context.Context, nodePath, piCLI string, usesNode bool) string {
	pCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	if usesNode {
		cmd = exec.CommandContext(pCtx, nodePath, piCLI, "--version")
	} else {
		cmd = exec.CommandContext(pCtx, piCLI, "--version")
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	txt := strings.TrimSpace(string(out))
	if idx := strings.IndexByte(txt, '\n'); idx >= 0 {
		txt = strings.TrimSpace(txt[:idx])
	}
	if len(txt) > 32 {
		txt = txt[:32]
	}
	return txt
}

func detectConfiguredProviders(userHome string, extraEnv map[string]string) []string {
	seen := map[string]struct{}{}
	add := func(name string) {
		if clean := strings.TrimSpace(strings.ToLower(name)); clean != "" {
			seen[clean] = struct{}{}
		}
	}
	for _, spec := range providerEnvKeys {
		if strings.TrimSpace(os.Getenv(spec.Env)) != "" || strings.TrimSpace(extraEnv[spec.Env]) != "" {
			add(spec.Provider)
		}
	}
	piAgentDir := strings.TrimSpace(os.Getenv("PI_CODING_AGENT_DIR"))
	if piAgentDir == "" && userHome != "" {
		piAgentDir = filepath.Join(userHome, ".pi", "agent")
	}
	if piAgentDir != "" {
		collectProvidersFromJSONMap(filepath.Join(piAgentDir, "auth.json"), add)
		collectProvidersFromModelsFile(filepath.Join(piAgentDir, "models.json"), add)
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func collectProvidersFromJSONMap(path string, add func(string)) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var authMap map[string]any
	if json.Unmarshal(raw, &authMap) != nil {
		return
	}
	for k, v := range authMap {
		if v != nil {
			add(k)
		}
	}
}

func collectProvidersFromModelsFile(path string, add func(string)) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var parsed struct {
		Providers map[string]any `json:"providers"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return
	}
	for k, v := range parsed.Providers {
		if v != nil {
			add(k)
		}
	}
}

func fileExists(path string) bool {
	if path == "" {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func executableExists(path string) bool {
	if path == "" {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode()&0o111 != 0
}
