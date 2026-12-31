package clef

import (
	"context"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func (g *Gateway) guardianSnapshot() *clefpb.GuardianPolicy {
	if g.guardian == nil {
		return nil
	}
	p := guardianPolicyToPB(g.guardian.Policy())
	prefs, choices := g.guardian.ConversationPreferences()
	for key, choice := range choices {
		tool, sid, _ := strings.Cut(key, ":")
		session := g.sessionSnapshot(sid)
		if session.GetToolId() == tool && choice.Target == g.conversationTarget(session) {
			prefs.Modes[key] = choice.Mode
		}
	}
	p.AgentModes = prefs.Modes
	p.Revision = prefs.Revision
	return p
}

func (g *Gateway) publishGuardian() *clefpb.GuardianPolicy {
	p := g.guardianSnapshot()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_GUARDIAN_UPDATED, "", p)
	return p
}

func (g *Gateway) changeAgentPermission(conn *peerConn, in *clefpb.AgentPermissionChange) (*clefpb.GuardianPolicy, error) {
	if conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return nil, errors.New("agent permissions require a local host")
	}
	if !adapters.SupportsRunPermission(in.GetToolId()) || g.guardian == nil {
		return nil, errors.New("unsupported agent runtime")
	}
	g.launchMu.Lock()
	defer g.launchMu.Unlock()
	session, err := g.activeSession(in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if session.ToolId != in.ToolId || !localReviewEnv(session.ExecutionEnv) || session.SshHostId != "" {
		return nil, errors.New("agent no longer matches local session")
	}
	if g.strictRun(session.Id) && in.Mode != auth.AgentAsk {
		return nil, errors.New("strict permissions cannot be elevated")
	}
	if err = g.guardian.SetConversationMode(in.ToolId, session.Id, g.conversationTarget(session), in.Mode, in.Revision, in.ConfirmFull); err != nil {
		return nil, err
	}
	return g.publishGuardian(), nil
}

func (g *Gateway) configureAgentTurn(ctx context.Context, req *clefpb.SendPromptRequest, turn *adapters.TurnRequest) adapters.RunPermission {
	a, _ := ctx.Value(agentRunKey{}).(agentRun)
	permission := adapters.RunPermission{Mode: a.mode, Target: a.target, Revision: a.revision}
	scope := adapters.WorkspaceScope{Mode: req.GetWorkspaceMode(), BatchEdit: ctx.Value(batchEditKey{}) == true}
	if a.repair != nil {
		scope.BatchEdit = true
		turn.WorkerIsolationKey += "/local-repair"
	}
	if a.repair == nil && scope.BatchEdit && a.parentRun != "" && a.root != req.GetSessionId() && g.runPermissionCurrent(a, req.GetSessionId()) {
		child := g.sessionSnapshot(req.GetSessionId())
		if child.GetWorktreeMode() == "worktree" && child.GetProjectId() == a.project && child.GetToolId() == turn.ToolID {
			scope.DelegatedWorktree = child.GetWorktreePath()
		}
	}
	permission.Configure(turn, structuredPermissionModeName(g.currentPermissionMode()), scope)
	return permission
}

func (g *Gateway) currentPermissionMode() clefpb.PermissionMode {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	return g.permissionMode
}

func (g *Gateway) effectivePermissionMode(sessionID string) clefpb.PermissionMode {
	if sess := g.sessionSnapshot(sessionID); sess != nil {
		if mode := sess.GetPermissionMode(); mode != clefpb.PermissionMode_PERMISSION_MODE_UNSPECIFIED {
			return mode
		}
	}
	return g.currentPermissionMode()
}
