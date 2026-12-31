package clef

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

type agentRunKey struct{}
type agentRun struct {
	repair                     *repairLaunch
	mode                       string
	peer                       *peerConn
	root, run, project, target string
	parent, parentRun          string
	revision                   uint32
	epoch                      int64
}

func (g *Gateway) conversationTarget(s *clefpb.Session) string {
	if s == nil || s.Archived || s.SshHostId != "" || !localReviewEnv(s.ExecutionEnv) {
		return ""
	}
	project := g.projectSnapshot(s.ProjectId)
	receiver := g.receiver(&clefpb.SendPromptRequest{SessionId: s.Id, ToolId: s.ToolId})
	fields := []string{s.Id, s.ProjectId, project.GetDir(), s.ToolId, receiver, s.WorktreePath, s.WorktreeMode, s.Branch, s.AgentProfileId}
	if s.WorkspaceId != "" {
		owner := g.sessionSnapshot(s.WorkspaceId)
		fields = append(fields, s.WorkspaceId, owner.GetWorktreePath(), owner.GetBranch(), owner.GetBaselineRevision())
	}
	return fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "%q/%q", fields, project.GetDirs())))
}

func (g *Gateway) strictRun(sid string) bool {
	const strict = clefpb.PermissionMode_PERMISSION_MODE_STRICT
	return g.currentPermissionMode() == strict || g.effectivePermissionMode(sid) == strict
}

func (g *Gateway) permissionFor(conn *peerConn, req *clefpb.SendPromptRequest) agentRun {
	a := agentRun{peer: conn, mode: auth.AgentAsk, root: req.SessionId}
	if conn == nil || !isLocalIPCTransport(conn.peer.Transport) || g.guardian == nil || !adapters.SupportsRunPermission(req.ToolId) {
		return a
	}
	sess := g.sessionSnapshot(req.SessionId)
	if sess == nil || sess.ToolId != req.ToolId || !g.localThread(sess) {
		return a
	}
	a.epoch = g.coordinationEpoch(sess)
	if replacementFor(req) != nil {
		a.epoch++
	}
	a.project = sess.GetProjectId()
	a.target = g.conversationTarget(sess)
	if a.target == "" || g.strictRun(req.SessionId) {
		return a
	}
	a.mode, a.revision = g.guardian.ConversationMode(req.ToolId, req.SessionId, a.target)
	return a
}

func (g *Gateway) scopedPermission(parent, run string, req *clefpb.SendPromptRequest) agentRun {
	raw, _ := g.dispatchGrants.Load(run)
	binding, ok := raw.(dispatchBinding)
	if !ok || binding.owner != parent || run == "" {
		return agentRun{mode: auth.AgentAsk}
	}
	a := binding.authority
	a.parent, a.parentRun = parent, run
	if !adapters.SupportsRunPermission(req.ToolId) || g.strictRun(req.SessionId) {
		a.mode = auth.AgentAsk
	}
	return a
}

type dispatchBinding struct {
	owner     string
	authority agentRun
}

func (g *Gateway) runPermissionCurrent(a agentRun, sid string) bool {
	if a.mode == auth.AgentAsk {
		return true
	}
	if g.guardian == nil || a.peer == nil || !isLocalIPCTransport(a.peer.peer.Transport) || a.revision != g.guardian.SecurityRevision() {
		return false
	}
	if g.strictRun(a.root) || g.strictRun(sid) {
		return false
	}
	if !g.validRunRoot(a) {
		return false
	}
	if sid == a.root {
		return true
	}
	child := g.sessionSnapshot(sid)
	return child != nil && child.ProjectId == a.project && g.localProjectThread(child)
}

func (g *Gateway) checkRunPermission(a agentRun, sid string) error {
	if !g.runPermissionCurrent(a, sid) {
		return errors.New("run permission changed")
	}
	return nil
}

func (g *Gateway) bindRun(ctx context.Context, conn *peerConn, runID string, req *clefpb.SendPromptRequest) (context.Context, *peerConn, func()) {
	a, ok := ctx.Value(agentRunKey{}).(agentRun)
	if !ok {
		a = g.permissionFor(conn, req)
	}
	if a.run == "" {
		a.run = runID
	}
	ctx = context.WithValue(ctx, agentRunKey{}, a)
	if a.mode != auth.AgentAsk {
		ctx = withLaunchGuard(ctx, func() error { return g.checkRunPermission(a, req.SessionId) })
	}
	if !dispatchMode(req.WorkspaceMode) && req.WorkspaceMode != startThreadsMode {
		return ctx, a.peer, func() {}
	}
	if a.peer == nil || runID == "" {
		return ctx, a.peer, func() {}
	}
	g.dispatchGrants.Store(runID, dispatchBinding{owner: req.SessionId, authority: a})
	return ctx, a.peer, func() { g.releaseDispatchGrant(req.SessionId, runID) }
}

func (g *Gateway) releaseDispatchGrant(parent, run string) {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	if g.ledger.ActiveWaves[run] != nil {
		return
	}
	for _, w := range g.ledger.Pending[parent] {
		if w.ParentRunID == run {
			return
		}
	}
	g.dispatchGrants.Delete(run)
}

func (g *Gateway) validRunRoot(a agentRun) bool {
	root := g.sessionSnapshot(a.root)
	return root != nil && g.coordinationEpoch(root) == a.epoch && a.target != "" && g.conversationTarget(root) == a.target
}
