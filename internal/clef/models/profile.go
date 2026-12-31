package models

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/pelletier/go-toml/v2"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func profileBinding(t *adapters.TurnRequest, home string) string {
	fields := []string{t.ToolID, t.SessionID, t.ExecSpecBase.ProfileID, home}
	for _, key := range profileAuthEnv(t.ToolID) {
		fields = append(fields, t.Env[key])
	}
	files := profileAuthFiles(t.ToolID)
	if t.ToolID == "dsh" && t.Env["DSH_HOME"] != "" {
		files = nil
	}
	for _, name := range files {
		revision, ok := profileFileRevision(home, name)
		if !ok {
			return ""
		}
		if revision != "" {
			fields = append(fields, name, revision)
		}
	}
	return fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "%q", fields)))
}

func profileFileRevision(home, name string) (string, bool) {
	info, err := os.Lstat(filepath.Join(home, name))
	if os.IsNotExist(err) {
		return "", true
	}
	if err != nil || !info.Mode().IsRegular() {
		return "", false
	}
	if name != ".qwen/settings.json" && name != ".grok/config.toml" {
		return fmt.Sprint(info.ModTime().UnixNano(), info.Size()), true
	}
	return profileConfigRevision(home, name, info)
}

func profileConfigRevision(home, name string, info os.FileInfo) (string, bool) {
	const maxConfigBytes = 1 << 20
	if info.Size() > maxConfigBytes {
		return "", false
	}
	file, err := os.OpenInRoot(home, name)
	if err != nil {
		return "", false
	}
	defer func() { _ = file.Close() }()
	current, err := file.Stat()
	if err != nil || !os.SameFile(info, current) || current.Size() != info.Size() {
		return "", false
	}
	data, err := io.ReadAll(io.LimitReader(file, current.Size()+1))
	if err != nil || int64(len(data)) != current.Size() {
		return "", false
	}
	return modelConfigRevision(name, data)
}

func modelConfigRevision(name string, data []byte) (string, bool) {
	var settings map[string]any
	switch name {
	case ".qwen/settings.json":
		if json.Unmarshal(data, &settings) != nil || settings == nil {
			return "", false
		}
		delete(settings, "$version")
	case ".grok/config.toml":
		if toml.Unmarshal(data, &settings) != nil {
			return "", false
		}
		if marketplace, ok := settings["marketplace"].(map[string]any); ok {
			delete(marketplace, "default_skills_installs_purged")
			if len(marketplace) == 0 {
				delete(settings, "marketplace")
			}
		}
	default:
		return "", false
	}
	if len(settings) == 0 {
		return "", true
	}
	canonical, err := json.Marshal(settings)
	if err != nil {
		return "", false
	}
	return fmt.Sprintf("%x", sha256.Sum256(canonical)), true
}

func profileAuthEnv(tool string) []string {
	switch tool {
	case "qwen":
		return []string{"QWEN_API_KEY", "DASHSCOPE_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "QWEN_CODE_HOME"}
	case "grok":
		return []string{"XAI_API_KEY", "XAI_BASE_URL", "GROK_API_KEY", "GROK_HOME"}
	case "dsh":
		return []string{"DSH_HOME", "DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL", "SOLIR_MAAS_API_KEY"}
	}
	return []string{"CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENCODE_CONFIG", "PI_CODING_AGENT_DIR"}
}

func profileAuthFiles(tool string) []string {
	switch tool {
	case "claude":
		return []string{".claude/.credentials.json"}
	case "gemini":
		return []string{".gemini/oauth_creds.json", ".gemini/google_accounts.json"}
	case "opencode":
		return []string{".local/share/opencode/auth.json"}
	case "pi":
		return []string{".pi/agent/auth.json"}
	case "qwen":
		return []string{".qwen/oauth_creds.json", ".qwen/settings.json"}
	case "grok":
		return []string{".grok/auth.json", ".grok/config.toml"}
	case "dsh":
		return []string{".dsh/.credentials.yaml", ".dsh/.env"}
	}
	return nil
}
