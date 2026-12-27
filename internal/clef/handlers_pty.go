package clef

import (
	"context"
	"fmt"
	"log/slog"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) registerPTYHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_TERMINAL_SOURCES] = g.opTerminalSources
	g.handlers[clefpb.ClefOp_CLEF_OP_PTY_LIST] = g.opPtyList
	g.handlers[clefpb.ClefOp_CLEF_OP_PTY_SPAWN] = g.opPtySpawn
	g.handlers[clefpb.ClefOp_CLEF_OP_PTY_RESIZE] = g.opPtyResize
	g.handlers[clefpb.ClefOp_CLEF_OP_PTY_KILL] = g.opPtyKill
}

func (g *Gateway) PTYAgentView() *sandbox.AgentPTYView {
	if g.pty == nil {
		return nil
	}
	return g.pty.AgentView()
}

func (g *Gateway) opPtyList(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PtyListRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	if g.pty == nil {
		return &clefpb.PtyListResponse{}, nil
	}
	sessions := g.listPTYSessionsForPeer(conn, in.GetProjectId())
	out := make([]*clefpb.PtySessionInfo, 0, len(sessions))
	for _, info := range sessions {
		out = append(out, projection.PTYSession(info))
	}
	return &clefpb.PtyListResponse{Sessions: out}, nil
}

func (g *Gateway) listPTYSessionsForPeer(conn *peerConn, projectID string) []sandbox.PtySessionInfo {
	if localToolUser(conn) {
		return g.pty.ListAllLocal(projectID)
	}
	if conn != nil && conn.peer.Transport == "iroh-p2p" && conn.peer.DevicePubKeyHex != "" {
		return g.pty.ListForPairedPeer(projectID)
	}
	return nil
}

func (g *Gateway) opPtySpawn(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requirePTYUser(conn, "spawning interactive pty sessions requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.PtySpawnRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if selectsTerminalSource(&in) {
		return g.spawnTerminalSource(ctx, conn, &in)
	}
	if hostID := g.sshHostForWorkspace(in.GetProjectId(), in.GetSessionId()); hostID != "" {
		var resp clefpb.PtySpawnResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PTY_SPAWN, &in, &resp); err != nil {
			return nil, err
		}
		if resp.GetSession() != nil {
			g.registerSSHPtyHost(resp.GetSession().GetSessionId(), hostID)
		}
		return &resp, nil
	}
	if g.pty == nil {
		return nil, fmt.Errorf("pty manager unavailable")
	}
	if in.GetProfile() == clefpb.PtyProfile_PTY_PROFILE_HOST_SHELL {
		return nil, fmt.Errorf("unrestricted host shell is unavailable")
	}
	cwd, err := g.ptyThreadDir(in.GetProjectId(), in.GetCwd())
	if err != nil {
		return nil, err
	}
	info, err := g.pty.Spawn(ctx, sandbox.PtySpawnInput{
		SessionID: in.GetSessionId(),
		ProjectID: in.GetProjectId(),
		Cwd:       cwd,
		Profile:   projection.PTYProfile(in.GetProfile()),
		Cols:      sandbox.ClampPTYDimension(in.GetCols(), 80),
		Rows:      sandbox.ClampPTYDimension(in.GetRows(), 24),
		Shell:     in.GetShell(),
		Args:      in.GetArgs(),
	})
	if err != nil {
		return nil, err
	}
	return &clefpb.PtySpawnResponse{Session: projection.PTYSession(info)}, nil
}

func (g *Gateway) opPtyResize(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requirePTYUser(conn, "resizing interactive pty sessions requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.PtyResizeRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForPTY(in.GetSessionId()); hostID != "" {
		var resp clefpb.PtyResizeResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PTY_RESIZE, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	if g.pty == nil {
		return nil, fmt.Errorf("pty manager unavailable")
	}
	info, err := g.pty.Resize(
		in.GetSessionId(),
		sandbox.ClampPTYDimension(in.GetCols(), 80),
		sandbox.ClampPTYDimension(in.GetRows(), 24),
	)
	if err != nil {
		return nil, err
	}
	return &clefpb.PtyResizeResponse{Session: projection.PTYSession(info)}, nil
}

func (g *Gateway) opPtyKill(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requirePTYUser(conn, "killing interactive pty sessions requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.PtyKillRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForPTY(in.GetSessionId()); hostID != "" {
		var resp clefpb.PtyKillResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PTY_KILL, &in, &resp); err != nil {
			return nil, err
		}
		g.deleteSSHPtyHost(in.GetSessionId())
		return &resp, nil
	}
	if g.pty == nil {
		return nil, fmt.Errorf("pty manager unavailable")
	}
	killed, err := g.pty.Kill(in.GetSessionId())
	if err != nil {
		return nil, err
	}
	return &clefpb.PtyKillResponse{
		SessionId: in.GetSessionId(),
		Killed:    killed,
	}, nil
}

func (g *Gateway) handleInboundPTYChunk(conn *peerConn, payload []byte) {
	if !localToolUser(conn) {
		slog.Debug("rejected non-local inbound pty chunk", "transport", peerTransportOf(conn))
		return
	}
	sessionID, data, err := bus.DecodeBinaryChunk(payload)
	if err != nil {
		slog.Debug("invalid inbound pty chunk", "err", err)
		return
	}
	if g.forwardSSHPtyChunk(sessionID, data) {
		return
	}
	if g.pty == nil {
		return
	}
	if err := g.pty.Write(sessionID, data); err != nil {
		slog.Debug("pty stdin write failed", "sessionId", sessionID, "err", err)
	}
}

func (g *Gateway) handlePTYOutput(sessionID string, profile sandbox.PtyProfile, chunk []byte) {
	if len(chunk) == 0 {
		return
	}
	g.sendPTYChunk(sessionID, profile, chunk)
}

func (g *Gateway) handlePTYExit(sessionID string, profile sandbox.PtyProfile) {
	g.sendPTYChunk(sessionID, profile, nil)
}

func (g *Gateway) sendPTYChunk(sessionID string, profile sandbox.PtyProfile, chunk []byte) {
	framePayload, err := bus.EncodeBinaryChunk(sessionID, chunk)
	if err != nil {
		slog.Debug("encode pty chunk failed", "sessionId", sessionID, "err", err)
		return
	}
	for _, p := range g.snapshotPeers() {
		if !peerCanReceivePTYOutput(p.peer, profile) {
			continue
		}
		g.trySendFrame(p, bus.FrameKindPTYChunk, framePayload)
	}
}

func peerCanReceivePTYOutput(peer PeerContext, profile sandbox.PtyProfile) bool {
	if isLocalIPCTransport(peer.Transport) {
		return localReviewPeer(peer)
	}
	if profile != sandbox.PtyProfileSandboxed {
		return false
	}
	return peer.Transport == "iroh-p2p" && peer.DevicePubKeyHex != ""
}

func (g *Gateway) snapshotPeers() []*peerConn {
	g.peersMu.RLock()
	defer g.peersMu.RUnlock()
	out := make([]*peerConn, 0, len(g.peers))
	for p := range g.peers {
		out = append(out, p)
	}
	return out
}

func requirePTYUser(conn *peerConn, detail string) error {
	if localToolUser(conn) {
		return nil
	}
	return nativeHostRequired(detail)
}

func requireLocalIPCPeer(conn *peerConn, detail string) error {
	if conn != nil && isLocalIPCTransport(conn.peer.Transport) {
		return nil
	}
	return nativeHostRequired(detail)
}

func nativeHostRequired(detail string) error {
	return &RemoteRPCError{
		Code:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
		Reason:  "ERR_NATIVE_HOST_REQUIRED",
		Domain:  DomainClef,
		I18NKey: "err.native_host_required",
		Detail:  detail,
	}
}

func peerTransportOf(conn *peerConn) string {
	if conn == nil {
		return ""
	}
	return conn.peer.Transport
}

func (g *Gateway) ptyThreadDir(pid, cwd string) (string, error) {
	if pid == "" || cwd == "" {
		return "", fmt.Errorf("select a writable workspace for the terminal")
	}
	g.stateMu.RLock()
	sid := ""
	for id, sess := range g.sessionsMeta {
		if sess.GetProjectId() == pid && sess.GetWorktreePath() == cwd && !sess.GetArchived() {
			sid = id
			break
		}
	}
	g.stateMu.RUnlock()
	return g.resolveWritableSessionDir(pid, sid)
}
