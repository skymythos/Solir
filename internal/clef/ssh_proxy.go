package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clefclient"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) closeSSHClients() {
	g.sshClientsMu.Lock()
	clients := make([]*clefclient.Client, 0, len(g.sshClients))
	for id, c := range g.sshClients {
		if c != nil {
			clients = append(clients, c)
		}
		delete(g.sshClients, id)
	}
	clear(g.sshPtyHosts)
	g.sshClientsMu.Unlock()
	for _, c := range clients {
		if err := c.Close(); err != nil {
			slog.Debug("close ssh clef client", "err", err)
		}
	}
}

func (g *Gateway) getOrDialSSHClient(ctx context.Context, hostID string) (*clefclient.Client, error) {
	cleanID := strings.TrimSpace(hostID)
	if cleanID == "" {
		return nil, errors.New("ssh_host_id is required")
	}
	if g.sshManager == nil {
		return nil, errors.New("ssh remote manager is not initialized")
	}
	g.sshClientsMu.Lock()
	existing := g.sshClients[cleanID]
	g.sshClientsMu.Unlock()
	if existing != nil {
		select {
		case <-existing.Done():
			g.dropSSHClient(cleanID, existing)
		default:
			return existing, nil
		}
	}
	sock, err := g.sshManager.EnsureConnectedSocket(ctx, cleanID)
	if err != nil {
		return nil, fmt.Errorf("connect ssh host %s: %w", cleanID, err)
	}
	return g.dialSSHClient(ctx, cleanID, sock)
}

func (g *Gateway) dialSSHClient(ctx context.Context, cleanID, sock string) (*clefclient.Client, error) {
	client, err := clefclient.Dial(ctx, sock, "", clefclient.Handlers{
		OnSyncDelta: g.makeSSHSyncDeltaForwarder(cleanID),
		OnPTYChunk:  g.forwardRemoteSSHPtyChunk,
	})
	if err != nil {
		return nil, fmt.Errorf("dial remote solird on ssh host %s: %w", cleanID, err)
	}
	if err := client.SendSyncHello("", nil); err != nil {
		if closeErr := client.Close(); closeErr != nil {
			slog.Debug("close failed ssh client", "hostId", cleanID, "err", closeErr)
		}
		return nil, fmt.Errorf("send sync hello to ssh host %s: %w", cleanID, err)
	}
	g.sshClientsMu.Lock()
	if g.sshClients == nil {
		g.sshClients = make(map[string]*clefclient.Client)
	}
	g.sshClients[cleanID] = client
	g.sshClientsMu.Unlock()
	return client, nil
}

func (g *Gateway) dropSSHClient(hostID string, target *clefclient.Client) {
	g.sshClientsMu.Lock()
	if g.sshClients[hostID] == target {
		delete(g.sshClients, hostID)
	}
	g.sshClientsMu.Unlock()
}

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
		if g.sshHostForPTY(streamID) == "" {
			return
		}
		g.deleteSSHPtyHost(streamID)
		g.handlePTYExit(streamID, sandbox.PtyProfileSandboxed)
		return
	}
	g.handlePTYOutput(streamID, sandbox.PtyProfileSandboxed, data)
}

func (g *Gateway) proxySSHOp(ctx context.Context, hostID string, op clefpb.ClefOp, reqMsg, respMsg proto.Message) error {
	client, err := g.getOrDialSSHClient(ctx, hostID)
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

func (g *Gateway) registerSSHPtyHost(ptyID, hostID string) {
	cleanPTY := strings.TrimSpace(ptyID)
	cleanHost := strings.TrimSpace(hostID)
	if cleanPTY == "" || cleanHost == "" {
		return
	}
	g.sshClientsMu.Lock()
	if g.sshPtyHosts == nil {
		g.sshPtyHosts = make(map[string]string)
	}
	g.sshPtyHosts[cleanPTY] = cleanHost
	g.sshClientsMu.Unlock()
}

func (g *Gateway) sshHostForPTY(ptyID string) string {
	cleanPTY := strings.TrimSpace(ptyID)
	if cleanPTY == "" {
		return ""
	}
	g.sshClientsMu.Lock()
	hostID := g.sshPtyHosts[cleanPTY]
	g.sshClientsMu.Unlock()
	return hostID
}

func (g *Gateway) deleteSSHPtyHost(ptyID string) {
	g.sshClientsMu.Lock()
	delete(g.sshPtyHosts, strings.TrimSpace(ptyID))
	g.sshClientsMu.Unlock()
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
	hostID := g.sshHostForPTY(streamID)
	if hostID == "" {
		return false
	}
	g.sshClientsMu.Lock()
	client := g.sshClients[hostID]
	g.sshClientsMu.Unlock()
	if client == nil {
		return true
	}
	if err := client.SendPTYChunk(streamID, data); err != nil {
		slog.Debug("forward ssh pty chunk failed", "streamId", streamID, "hostId", hostID, "err", err)
	}
	return true
}
