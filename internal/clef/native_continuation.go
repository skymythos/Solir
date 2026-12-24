package clef

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"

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
	for _, key := range []string{"CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENCODE_CONFIG", "PI_CODING_AGENT_DIR"} {
		fields = append(fields, t.Env[key])
	}
	for _, name := range profileAuthFiles(t.ToolID) {
		info, err := os.Lstat(filepath.Join(home, name))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() {
			return ""
		}
		fields = append(fields, name, fmt.Sprint(info.ModTime().UnixNano(), info.Size()))
	}
	return fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "%q", fields)))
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
