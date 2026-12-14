package clef

import (
	"context"
	"fmt"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) registerSandboxAndToolHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_GET] = g.opSandboxGet
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_MOVE_ROOT] = g.opSandboxMoveRoot
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_SET_DISCOVERY] = g.opSandboxSetDiscovery
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH] = g.opSandboxGrantPath
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_REVOKE_PATH] = g.opSandboxRevokePath
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_ALLOW_DOMAIN] = g.opSandboxAllowDomain
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_REMOVE_DOMAIN] = g.opSandboxRemoveDomain
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_IMPORT_AUTH] = g.opSandboxImportAuth
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_SET_COMPUTER_USE] = g.opSandboxSetComputerUse

	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_LIST] = g.opToolsList
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_SCAN] = g.opToolsScan
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_SET_PATH] = g.opToolsSetPath
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_INSTALL] = g.opToolsInstall
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_UPGRADE] = g.opToolsUpgrade

	g.registerUpdaterHandlers()
}

func (g *Gateway) opSandboxGet(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	return sandboxPolicyToPB(g.cfg.Policy.Snapshot(), g.cfg.UserHome), nil
}

func (g *Gateway) opSandboxMoveRoot(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.MoveSandboxRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	snap, err := g.cfg.Policy.MoveRoot(in.GetNewRootPath())
	if err != nil {
		return nil, err
	}
	out := sandboxPolicyToPB(snap, g.cfg.UserHome)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SANDBOX, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SANDBOX_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opSandboxSetDiscovery(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetDiscoveryAccessRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	snap, err := g.cfg.Policy.SetDiscovery(in.GetAllowPathScan(), in.GetAllowAuthCheck())
	if err != nil {
		return nil, err
	}
	out := sandboxPolicyToPB(snap, g.cfg.UserHome)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SANDBOX, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SANDBOX_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opSandboxSetComputerUse(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetComputerUseRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	snap, err := g.cfg.Policy.SetComputerUse(in.GetEnabled())
	if err != nil {
		return nil, err
	}
	if g.cfg.ComputerUse != nil {
		g.cfg.ComputerUse.SetEnabled(in.GetEnabled())
	}
	out := sandboxPolicyToPB(snap, g.cfg.UserHome)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SANDBOX, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SANDBOX_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opSandboxGrantPath(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.GrantPathRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	snap, err := g.cfg.Policy.GrantPath(sandbox.PathGrant{
		Path:      in.GetPath(),
		Access:    accessFromPB(in.GetAccess()),
		Scope:     grantScopeFromPB(in.GetScope()),
		ProjectID: in.GetProjectId(),
	})
	if err != nil {
		return nil, err
	}
	out := sandboxPolicyToPB(snap, g.cfg.UserHome)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SANDBOX, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SANDBOX_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opSandboxRevokePath(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.RevokePathRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	snap, err := g.cfg.Policy.RevokePath(in.GetPath(), in.GetProjectId())
	if err != nil {
		return nil, err
	}
	out := sandboxPolicyToPB(snap, g.cfg.UserHome)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SANDBOX, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SANDBOX_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opSandboxAllowDomain(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.AllowDomainRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	snap, err := g.cfg.Policy.AllowDomain(sandbox.DomainRule{
		Host:      in.GetHost(),
		Scope:     grantScopeFromPB(in.GetScope()),
		ProjectID: in.GetProjectId(),
	})
	if err != nil {
		return nil, err
	}
	out := sandboxPolicyToPB(snap, g.cfg.UserHome)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SANDBOX, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SANDBOX_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opSandboxRemoveDomain(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.RemoveDomainRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	snap, err := g.cfg.Policy.RemoveDomain(in.GetHost(), in.GetProjectId())
	if err != nil {
		return nil, err
	}
	out := sandboxPolicyToPB(snap, g.cfg.UserHome)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SANDBOX, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SANDBOX_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opSandboxImportAuth(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ImportAuthRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		return nil, err
	}
	profileID := fallbackStr(in.GetProfileId(), "default")
	copied, err := layout.ImportHostAuth(g.cfg.UserHome, profileID, in.GetToolId())
	if err != nil {
		return nil, err
	}
	if len(copied) > 0 {
		if strings.EqualFold(in.GetToolId(), "agy") {
			invalidateAgyAuthMarker(layout.ProfileHome(profileID))
		}
		if g.cfg.Tools != nil {
			out := toolListToPB(g.cfg.Tools.List())
			g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
		}
	}
	return &clefpb.ImportAuthResponse{
		Imported:    len(copied) > 0,
		ProfileId:   profileID,
		ToolId:      in.GetToolId(),
		CopiedFiles: copied,
	}, nil
}

func (g *Gateway) opToolsList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	return toolListToPB(g.cfg.Tools.List()), nil
}

func (g *Gateway) opToolsScan(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ScanToolsRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	snap := g.cfg.Policy.Snapshot()
	if !snap.Discovery.AllowPathScan {
		return nil, fmt.Errorf("host discovery permission has not been granted yet")
	}
	out := toolListToPB(g.cfg.Tools.List())
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opToolsSetPath(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetToolPathRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if err := g.cfg.Tools.SetCustomPath(in.GetToolId(), in.GetCustomPath()); err != nil {
		return nil, err
	}
	out := toolListToPB(g.cfg.Tools.List())
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opToolsInstall(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.InstallToolRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	spec, method, err := g.cfg.Tools.ResolveInstallCommand(in.GetToolId(), installMethodFromPB(in.GetMethod()))
	if err != nil {
		return nil, err
	}
	reply, _, err := g.RequestApproval(ctx, conn, &clefpb.ApprovalRequest{
		ApprovalId:     fmt.Sprintf("ap-tool-%d", time.Now().UnixNano()),
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_TOOL_INSTALL,
		RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource: fmt.Sprintf("Install %s (%s)", spec.Name, method.Label),
		ImpactScope:    method.Command,
	})
	if err != nil {
		return nil, fmt.Errorf("tool install approval rejected: %w", err)
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_DENY {
		return nil, fmt.Errorf("tool install approval rejected")
	}

	installErr := g.cfg.Tools.Install(ctx, in.GetToolId(), method.Kind, func(line string) {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_LOG, "", &clefpb.ToolLogDelta{
			ToolId: in.GetToolId(), Line: line,
		})
	})
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_LOG, "", &clefpb.ToolLogDelta{
		ToolId: in.GetToolId(), Done: true, Success: installErr == nil,
	})
	if installErr != nil {
		return nil, installErr
	}
	out := toolListToPB(g.cfg.Tools.List())
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opToolsUpgrade(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.UpgradeToolRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	payload, err := proto.Marshal(&clefpb.InstallToolRequest{ToolId: in.GetToolId()})
	if err != nil {
		return nil, err
	}
	return g.opToolsInstall(ctx, conn, &clefpb.RpcRequest{
		ReqId: req.GetReqId(), Op: clefpb.ClefOp_CLEF_OP_TOOLS_INSTALL, Payload: payload,
	})
}
