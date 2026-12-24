package clef

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/pelletier/go-toml/v2"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) configureContinuation(req *clefpb.SendPromptRequest, turn *adapters.TurnRequest, policy sandbox.PersistedPolicy) {
	if !g.supportsContinuation(turn.ToolID) || g.cfg.Sessions == nil || req.WorkspaceMode == "" || req.WorkspaceMode == "coordinate" {
		return
	}
	sess := g.sessionSnapshot(turn.SessionID)
	if sess == nil || !g.localThread(sess) {
		return
	}
	history := g.cfg.Sessions.History(turn.SessionID)
	if history.Latest.ID != turn.RunID {
		return
	}
	spec := turn.ExecSpecBase
	profile := spec.Layout.ProfileHome(spec.ProfileID)
	g.runStateMu.Lock()
	a := g.sessionActivity[turn.SessionID]
	digest := sha256.Sum256(fmt.Appendf(nil, "%x/%q/%t/%#v/%#v", a.nativeScope, []string{sess.ProjectId, sess.AgentProfileId, profile, turn.Env["CODEX_HOME"], turn.ApprovalPolicy, turn.SandboxMode}, turn.ReadOnly, policy.PathGrants, policy.DomainRules))
	a.resumeScope = fmt.Sprintf("%x", digest)
	g.sessionActivity[turn.SessionID] = a
	g.runStateMu.Unlock()
	turn.Thread = continuationFor(history, a.resumeScope, req.HandoffConfirmed)
	if turn.ToolID != "codex" {
		g.bindProfileThread(turn, history, profile)
	}
}

func (g *Gateway) bindProfileThread(turn *adapters.TurnRequest, history sessionlog.ThreadHistory, profile string) {
	account := profileBinding(turn, profile)
	if account == "" || turn.Thread.Account != account || (turn.Thread.Fork && turn.ToolID != "claude") || history.Previous.Receiver != history.Latest.Receiver {
		turn.Thread = &adapters.ThreadReference{Account: account}
	}
	if turn.Thread.ThreadID == "" && g.adapters != nil {
		g.adapters.DropSession(turn.SessionID)
	}
}

func (g *Gateway) supportsContinuation(tool string) bool {
	caps := g.adapters.Capabilities(tool)
	return tool == "codex" || caps.PersistentThreads == adapters.Native || caps.PersistentThreads == adapters.Fallback
}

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
	data, truncated, err := readBoundedFileBytes(file, current.Size(), maxConfigBytes)
	if err != nil || truncated || int64(len(data)) != current.Size() {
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

func continuationFor(h sessionlog.ThreadHistory, scope string, handoff bool) *adapters.ThreadReference {
	ref := &adapters.ThreadReference{}
	if handoff {
		return ref
	}
	if prev := h.Successful; prev.Native != nil && prev.Receiver == h.Latest.Receiver {
		ref.Account = prev.Native.Account
	}
	prior := h.Previous.Native
	fork := h.Previous.Restored || h.Previous.Epoch != h.Latest.Epoch
	if h.Previous.ID == "" && h.Origin != nil && h.Origin.Receiver == h.Latest.Receiver {
		prior = h.Origin.Native
		fork = true
	}
	if prior == nil {
		return ref
	}
	ref.Account = prior.Account
	if prior.Scope != scope {
		return ref
	}
	ref.ThreadID, ref.TurnID, ref.Fork = prior.ThreadID, prior.TurnID, fork
	return ref
}

func (g *Gateway) recordNativeThread(sid, run string, ref *adapters.ThreadReference) {
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	a := g.sessionActivity[sid]
	if a.runID != run || a.resumeScope == "" || ref.Account == "" || ref.TurnID == "" || ref.ThreadID == "" {
		return
	}
	a.native = &sessionlog.NativeThread{ThreadID: ref.ThreadID, TurnID: ref.TurnID, Account: ref.Account, Scope: a.resumeScope}
	g.sessionActivity[sid] = a
}
