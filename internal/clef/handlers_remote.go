package clef

import (
	"context"
	"errors"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/remote"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) initStageDSubsystems() error {
	sandboxRoot := g.resolveSandboxRootPath()
	layout, err := sandbox.NewLayout(sandboxRoot)
	if err != nil {
		return err
	}
	mgr, err := remote.OpenManager(remote.ManagerConfig{
		SolirHome: g.cfg.SolirHome,
		UserHome:  g.cfg.UserHome,
		Driver:    g.cfg.Driver,
		Layout:    layout,
	})
	if err != nil {
		return err
	}
	g.sshManager = mgr
	return nil
}

func (g *Gateway) registerRemoteHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_REMOTE_SSH_LIST] = g.opRemoteSshList
	g.handlers[clefpb.ClefOp_CLEF_OP_REMOTE_SSH_UPSERT] = g.opRemoteSshUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_REMOTE_SSH_DELETE] = g.opRemoteSshDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_REMOTE_SSH_CONNECT] = g.opRemoteSshConnect
	g.handlers[clefpb.ClefOp_CLEF_OP_REMOTE_SSH_DISCONNECT] = g.opRemoteSshDisconnect
	g.handlers[clefpb.ClefOp_CLEF_OP_ATTENTION_ACK] = g.opAttentionAck
}

func (g *Gateway) SSHManager() *remote.Manager {
	return g.sshManager
}

func (g *Gateway) publishRemoteSshSync() {
	if g.sshManager == nil {
		return
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_REMOTE,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_REMOTE_SSH_UPDATED,
		"",
		&clefpb.SshHostsListResponse{Hosts: g.sshManager.List()},
	)
}

func (g *Gateway) opRemoteSshList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	if g.sshManager == nil {
		return &clefpb.SshHostsListResponse{}, nil
	}
	return &clefpb.SshHostsListResponse{Hosts: g.sshManager.List()}, nil
}

func (g *Gateway) opRemoteSshUpsert(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SshHostUpsertRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.sshManager == nil {
		return nil, errors.New("ssh remote manager is not initialized")
	}
	saved, err := g.sshManager.Upsert(in.GetHost())
	if err != nil {
		return nil, err
	}
	g.publishRemoteSshSync()
	return saved, nil
}

func (g *Gateway) opRemoteSshDelete(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SshHostDeleteRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.sshManager == nil {
		return nil, errors.New("ssh remote manager is not initialized")
	}
	deleted, err := g.sshManager.Delete(in.GetHostId())
	if err != nil {
		return nil, err
	}
	if deleted {
		g.publishRemoteSshSync()
	}
	return &clefpb.SshHostDeleteResponse{
		HostId:  strings.TrimSpace(in.GetHostId()),
		Deleted: deleted,
	}, nil
}

func (g *Gateway) opRemoteSshConnect(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SshHostConnectRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.sshManager == nil {
		return nil, errors.New("ssh remote manager is not initialized")
	}
	host, err := g.sshManager.Connect(ctx, in.GetHostId())
	if err != nil {
		g.publishRemoteSshSync()
		return nil, err
	}
	g.publishRemoteSshSync()
	return host, nil
}

func (g *Gateway) opRemoteSshDisconnect(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SshHostDisconnectRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.sshManager == nil {
		return nil, errors.New("ssh remote manager is not initialized")
	}
	host, err := g.sshManager.Disconnect(in.GetHostId())
	if err != nil {
		return nil, err
	}
	g.publishRemoteSshSync()
	return host, nil
}

func (g *Gateway) opAttentionAck(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.AttentionAckRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	resp := &clefpb.AttentionAckResponse{
		SessionId:         sid,
		DismissedAtUnixMs: time.Now().UTC().UnixMilli(),
	}
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_REMOTE,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_ATTENTION_DISMISSED,
		sid,
		resp,
	)
	return resp, nil
}
