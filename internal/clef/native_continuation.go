package clef

import (
	"crypto/sha256"
	"fmt"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) configureContinuation(req *clefpb.SendPromptRequest, turn *adapters.TurnRequest, policy sandbox.PersistedPolicy) {
	if !g.supportsContinuation(turn.ToolID) || g.cfg.Sessions == nil || req.WorkspaceMode == "" || dispatchMode(req.WorkspaceMode) {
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
	turn.Thread = models.Continuation(turn, history, profile, a.resumeScope, req.HandoffConfirmed)
	if turn.ToolID != "codex" && turn.Thread.ThreadID == "" && g.adapters != nil {
		g.adapters.DropSession(turn.SessionID)
	}
}

func (g *Gateway) supportsContinuation(tool string) bool {
	caps := g.adapters.Capabilities(tool)
	return tool == "codex" || caps.PersistentThreads == adapters.Native || caps.PersistentThreads == adapters.Fallback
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
