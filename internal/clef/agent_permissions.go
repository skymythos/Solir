package clef

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	permissionWorkspaceRead    = "workspace_read"
	permissionWorkspaceWrite   = "workspace_write"
	permissionExecute          = "execute"
	permissionCommandExecution = "command_execution"
)

func (g *Gateway) guardianSnapshot() *clefpb.GuardianPolicy {
	if g.guardian == nil {
		return nil
	}
	p := guardianPolicyToPB(g.guardian.Policy())
	prefs := g.guardian.Preferences()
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
	if id := in.GetSessionId(); id != "" {
		session := g.sessionSnapshot(id)
		if session == nil || session.GetToolId() != in.GetToolId() {
			return nil, errors.New("agent no longer matches the session")
		}
	}
	if err := g.guardian.UpdatePermission(in.GetToolId(), in.GetSessionId(), in.GetMode(), in.GetRevision(), in.GetConfirmFull()); err != nil {
		return nil, err
	}
	return g.publishGuardian(), nil
}

type agentRunKey struct{}
type agentRun struct {
	mode string
	peer *peerConn
}

func (g *Gateway) permissionFor(conn *peerConn, req *clefpb.SendPromptRequest) agentRun {
	a := agentRun{peer: conn, mode: auth.AgentAsk}
	if conn == nil || !isLocalIPCTransport(conn.peer.Transport) || g.guardian == nil {
		return a
	}
	if g.currentPermissionMode() == clefpb.PermissionMode_PERMISSION_MODE_STRICT || g.effectivePermissionMode(req.SessionId) == clefpb.PermissionMode_PERMISSION_MODE_STRICT {
		return a
	}
	a.mode = g.guardian.Preferences().Mode(req.GetToolId(), req.GetSessionId())
	return a
}

func (g *Gateway) childPermission(parent string, req *clefpb.SendPromptRequest) agentRun {
	peer, _ := g.dispatchPeers.Load(g.dispatchRun(parent))
	conn, _ := peer.(*peerConn)
	return g.permissionFor(conn, req)
}
func (g *Gateway) bindRun(ctx context.Context, conn *peerConn, runID string, req *clefpb.SendPromptRequest) (context.Context, *peerConn, func()) {
	a, ok := ctx.Value(agentRunKey{}).(agentRun)
	if !ok {
		a = g.permissionFor(conn, req)
		ctx = context.WithValue(ctx, agentRunKey{}, a)
	}
	if req.GetWorkspaceMode() == "coordinate" && a.peer != nil {
		g.dispatchPeers.Store(runID, a.peer)
		return ctx, a.peer, func() { g.dispatchPeers.Delete(runID) }
	}
	return ctx, a.peer, func() {}
}

func (g *Gateway) configureAgentTurn(ctx context.Context, req *clefpb.SendPromptRequest, turn *adapters.TurnRequest) {
	a, ok := ctx.Value(agentRunKey{}).(agentRun)
	if !ok {
		return
	}
	turn.WorkerIsolationKey += "/" + a.mode
	turn.PermissionMode = a.mode
	if turn.ReadOnly || req.GetWorkspaceMode() != "write" {
		turn.PermissionMode = "standard"
		if a.mode == auth.AgentAsk {
			turn.PermissionMode = "strict"
			turn.ApprovalPolicy = "untrusted"
		}
		return
	}
	switch a.mode {
	case auth.AgentAsk:
		turn.PermissionMode = "strict"
		turn.ApprovalPolicy = "untrusted"
		if req.ToolId == "codex" {
			turn.SandboxMode = "read-only"
		}
	case auth.AgentAuto:
		if req.ToolId == "codex" {
			turn.SandboxMode = "workspace-write"
		}
	}
}

func (b *structuredStreamBridge) permitsPath(path string) bool {
	if path == "" || b.workDir == "" || strings.ContainsAny(path, ",\n\r\x00") {
		return false
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(b.workDir, path)
	}
	if sandbox.ValidateGrantPath(path, b.gw.cfg.UserHome) != nil {
		return false
	}
	rel, err := filepath.Rel(b.workDir, path)
	if err != nil || !filepath.IsLocal(rel) || rel == "." {
		return false
	}
	return b.safeFile(rel)
}
func (b *structuredStreamBridge) safeFile(rel string) bool {
	for seg := range strings.SplitSeq(rel, string(filepath.Separator)) {
		if strings.HasPrefix(seg, ".") || strings.EqualFold(seg, "solir.yaml") {
			return false
		}
	}
	root, err := os.OpenRoot(b.workDir)
	if err != nil {
		return false
	}
	allowed := regularWorkspacePath(root, rel)
	return root.Close() == nil && allowed
}

func regularWorkspacePath(root *os.Root, rel string) bool {
	for parent := filepath.Dir(rel); parent != "."; parent = filepath.Dir(parent) {
		info, err := root.Lstat(parent)
		if err != nil || !info.IsDir() {
			return false
		}
	}
	info, err := root.Lstat(rel)
	if os.IsNotExist(err) {
		return true
	}
	return err == nil && info != nil && info.Mode().IsRegular()
}

func (b *structuredStreamBridge) withinAgentScope(action string, prompt adapters.ApprovalPrompt) bool {
	if b.readOnly || b.workDir == "" || b.conn == nil || !isLocalIPCTransport(b.conn.peer.Transport) {
		return false
	}
	switch action {
	case permissionWorkspaceRead, permissionWorkspaceWrite:
		if b.toolID == "agy" {
			return filepath.IsAbs(prompt.ImpactScope) && b.permitsPath(prompt.ImpactScope)
		}
		return b.permitsPath(prompt.Target)
	case permissionExecute, permissionCommandExecution:
		return b.agentMode == auth.AgentFull && !prompt.CoordinatorDispatch
	}
	return false
}
