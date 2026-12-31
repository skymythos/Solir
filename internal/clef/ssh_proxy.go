package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) makeSSHSyncDeltaForwarder(hostID string) func(*clefpb.SyncDelta) {
	return func(delta *clefpb.SyncDelta) {
		if delta == nil || g.cfg.Bus == nil {
			return
		}
		g.cfg.Bus.PublishProtoSync(int32(delta.GetTopic()), int32(delta.GetOp()), delta.GetSessionId(), delta.GetPayload())
		if delta.GetTopic() == clefpb.SyncTopic_SYNC_TOPIC_SESSIONS && delta.GetOp() == clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED {
			var sess clefpb.Session
			if err := proto.Unmarshal(delta.GetPayload(), &sess); err == nil && sess.GetId() != "" {
				sess.ExecutionEnv = clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH
				sess.SshHostId = hostID
				g.stateMu.Lock()
				g.sessionsMeta[sess.GetId()] = &sess
				g.stateMu.Unlock()
			}
		}
	}
}

func (g *Gateway) forwardRemoteSSHPtyChunk(streamID string, data []byte) {
	if len(data) == 0 {
		if g.sshPeers.PTYHost(streamID) == "" {
			return
		}
		g.sshPeers.DeletePTY(streamID)
		g.handlePTYExit(streamID, sandbox.PtyProfileSandboxed)
		return
	}
	g.handlePTYOutput(streamID, sandbox.PtyProfileSandboxed, data)
}

func (g *Gateway) proxySSHOp(ctx context.Context, hostID string, op clefpb.ClefOp, reqMsg, respMsg proto.Message) error {
	hostID = strings.TrimSpace(hostID)
	if hostID == "" {
		return errors.New("ssh_host_id is required")
	}
	if g.sshManager == nil {
		return errors.New("ssh remote manager is not initialized")
	}
	if client := g.sshPeers.Client(hostID); client != nil {
		return client.Call(ctx, op, reqMsg, respMsg)
	}
	sock, err := g.sshManager.EnsureConnectedSocket(ctx, hostID)
	if err != nil {
		return fmt.Errorf("connect ssh host %s: %w", hostID, err)
	}
	client, err := g.sshPeers.Dial(ctx, hostID, sock, g.makeSSHSyncDeltaForwarder(hostID), g.forwardRemoteSSHPtyChunk)
	if err != nil {
		return err
	}
	return client.Call(ctx, op, reqMsg, respMsg)
}

func (g *Gateway) sshHostForProject(projectID string) string {
	pid := strings.TrimSpace(projectID)
	if pid == "" {
		return ""
	}
	g.stateMu.RLock()
	proj := g.projectsMeta[pid]
	g.stateMu.RUnlock()
	if proj == nil || proj.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH {
		return ""
	}
	return strings.TrimSpace(proj.GetSshHostId())
}

func (g *Gateway) sshHostForSession(sessionID string) string {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return ""
	}
	g.stateMu.RLock()
	sess := g.sessionsMeta[sid]
	g.stateMu.RUnlock()
	if sess == nil || sess.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH {
		return ""
	}
	return strings.TrimSpace(sess.GetSshHostId())
}

func (g *Gateway) sshHostForWorkspace(projectID, sessionID string) string {
	if hostID := g.sshHostForSession(sessionID); hostID != "" {
		return hostID
	}
	return g.sshHostForProject(projectID)
}

func (g *Gateway) createSSHProject(ctx context.Context, conn *peerConn, in *clefpb.CreateProjectRequest) (*clefpb.Project, error) {
	if err := requireLocalIPCPeer(conn, "SSH projects require local host"); err != nil {
		return nil, err
	}
	hostID := strings.TrimSpace(in.GetSshHostId())
	if hostID == "" {
		return nil, errors.New("ssh_host_id is required for SSH project")
	}
	remoteReq := proto.Clone(in).(*clefpb.CreateProjectRequest)
	remoteReq.ExecutionEnv = clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_LOCAL
	remoteReq.SshHostId = ""
	var proj clefpb.Project
	if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, remoteReq, &proj); err != nil {
		return nil, err
	}
	proj.ExecutionEnv = clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH
	proj.SshHostId = hostID
	permMode := g.currentPermissionMode()
	g.stateMu.Lock()
	g.projectsMeta[proj.GetId()] = &proj
	if mainSID := proj.GetMainSessionId(); mainSID != "" {
		g.sessionsMeta[mainSID] = &clefpb.Session{
			Id:             mainSID,
			Title:          proj.GetName(),
			ProjectId:      proj.GetId(),
			Branch:         proj.GetBranch(),
			ToolId:         proj.GetCoordinatorTool(),
			ExecutionEnv:   clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH,
			SshHostId:      hostID,
			PermissionMode: permMode,
		}
	}
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_PROJECT_UPDATED, "", &proj)
	return &proj, nil
}

func (g *Gateway) createSSHSession(ctx context.Context, in *clefpb.CreateSessionRequest) (*clefpb.Session, error) {
	hostID := strings.TrimSpace(in.GetSshHostId())
	if hostID == "" {
		hostID = g.sshHostForProject(in.GetProjectId())
	}
	if hostID == "" {
		return nil, errors.New("ssh_host_id is required for SSH session")
	}
	remoteReq := proto.Clone(in).(*clefpb.CreateSessionRequest)
	remoteReq.ExecutionEnv = clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_LOCAL
	remoteReq.SshHostId = ""
	var sess clefpb.Session
	if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, remoteReq, &sess); err != nil {
		return nil, err
	}
	sess.ExecutionEnv = clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH
	sess.SshHostId = hostID
	g.stateMu.Lock()
	g.sessionsMeta[sess.GetId()] = &sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sess.GetId(), &sess)
	return &sess, nil
}

func (g *Gateway) forwardSSHPtyChunk(streamID string, data []byte) bool {
	hostID := g.sshPeers.PTYHost(streamID)
	if hostID == "" {
		return false
	}
	client := g.sshPeers.Client(hostID)
	if client == nil {
		return true
	}
	if err := client.SendPTYChunk(streamID, data); err != nil {
		slog.Debug("forward ssh pty chunk failed", "streamId", streamID, "hostId", hostID, "err", err)
	}
	return true
}
