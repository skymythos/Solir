package clef

import (
	"context"
	"errors"
	"fmt"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func (g *Gateway) registerSandboxAndToolHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_GET] = g.opSandboxGet
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_MOVE_ROOT] = g.opSandboxMoveRoot
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_SET_DISCOVERY] = g.opSandboxSetDiscovery
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH] = g.opSandboxGrantPath
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_REVOKE_PATH] = g.opSandboxRevokePath
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_ALLOW_DOMAIN] = g.opSandboxAllowDomain
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_REMOVE_DOMAIN] = g.opSandboxRemoveDomain
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_CHECK_AUTH] = g.opSandboxCheckAuth
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_IMPORT_AUTH] = g.opSandboxImportAuth
	g.handlers[clefpb.ClefOp_CLEF_OP_SANDBOX_SET_COMPUTER_USE] = g.opSandboxSetComputerUse

	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_LIST] = g.opToolsList
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_SCAN] = g.opToolsScan
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_SET_PATH] = g.opToolsSetPath
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_INSTALL] = g.opToolsInstall
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_UPGRADE] = g.opToolsUpgrade
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_CHECK_UPDATES] = g.opToolsCheckUpdates
	g.handlers[clefpb.ClefOp_CLEF_OP_TOOLS_DETECT_HOST_APPS] = g.opToolsDetectHostApps

	g.registerUpdaterHandlers()
	g.registerSandboxProfileHandlers()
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

func (g *Gateway) opSandboxCheckAuth(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CheckAuthRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.GetToolId() != "agy" || g.cfg.Policy == nil || g.cfg.Driver == nil {
		return nil, fmt.Errorf("unsupported runtime login check")
	}
	sid := in.GetSessionId()
	if sid != "" && g.sessionSnapshot(sid) == nil {
		return nil, fmt.Errorf("session not found")
	}
	profile := g.resolveSessionSandboxProfileID(sid, g.cfg.Policy.Snapshot())
	err := g.probeAntigravity(ctx, fallbackStr(sid, "login-check"), profile)
	if err != nil && err.Error() != agySignedOut && err.Error() != agyDisconnected {
		return nil, err
	}
	result := &clefpb.CheckAuthResponse{ProfileId: profile, Ready: err == nil}
	if err != nil {
		layout, layoutErr := g.cfg.Policy.Layout()
		if layoutErr != nil {
			return nil, layoutErr
		}
		result.LoginHome = layout.ForTool("agy").ProfileHome(profile)
	}
	return result, nil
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
	if _, ok := g.cfg.Policy.ProfileByID(profileID); !ok {
		return nil, errors.New("unknown sandbox profile")
	}
	copied, err := layout.ImportHostAuth(g.cfg.UserHome, profileID, in.GetToolId())
	if err != nil {
		return nil, err
	}
	if len(copied) > 0 {
		g.publishSandboxSettingsUpdate()
	}
	if len(copied) > 0 && g.cfg.Tools != nil {
		out := enrichedToolListToPB(g.cfg.Tools.List())
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
	}
	return &clefpb.ImportAuthResponse{
		Imported:    len(copied) > 0,
		ProfileId:   profileID,
		ToolId:      in.GetToolId(),
		CopiedFiles: copied,
	}, nil
}

func enrichToolEntryPB(pb *clefpb.ToolEntry, entry tools.ToolEntry) *clefpb.ToolEntry {
	if pb == nil {
		return nil
	}
	pb.LatestVersion = entry.LatestVersion
	pb.UpdateAvailable = entry.UpdateAvailable
	pb.ReleaseNotesUrl = entry.ReleaseNotesURL
	pb.CheckedAtUnix = entry.CheckedAtUnix
	pb.UpgradeMethod = entry.UpgradeMethod
	return pb
}

func enrichedToolListToPB(res tools.ListResult) *clefpb.ListToolsResponse {
	pb := toolListToPB(res)
	for i, entry := range res.Tools {
		if i < len(pb.Tools) {
			enrichToolEntryPB(pb.Tools[i], entry)
		}
	}
	return pb
}

func (g *Gateway) opToolsList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	return enrichedToolListToPB(g.cfg.Tools.List()), nil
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
	out := enrichedToolListToPB(g.cfg.Tools.List())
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
	out := enrichedToolListToPB(g.cfg.Tools.List())
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opToolsCheckUpdates(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "checking tool updates requires local native host"); err != nil {
		return nil, err
	}
	if g.cfg.Tools == nil {
		return nil, fmt.Errorf("tools manager not initialized")
	}
	var in clefpb.CheckToolUpdatesRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	entries, err := g.cfg.Tools.CheckUpdates(ctx, in.GetToolIds(), in.GetForceRefresh())
	if err != nil {
		return nil, err
	}
	listed := g.cfg.Tools.List()
	listed.Tools = entries
	out := enrichedToolListToPB(listed)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opToolsDetectHostApps(_ context.Context, conn *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "detecting host applications requires local native host"); err != nil {
		return nil, err
	}
	appDirs := tools.DefaultHostAppDirs(g.cfg.UserHome)
	if g.cfg.Tools != nil {
		appDirs = g.cfg.Tools.HostAppSearchDirs()
	}
	entries, granted := tools.DetectHostApps(g.currentDiscoveryGrant(), appDirs)
	pbApps := make([]*clefpb.HostAppEntry, 0, len(entries))
	for _, entry := range entries {
		pbApps = append(pbApps, &clefpb.HostAppEntry{
			Id:        entry.ID,
			Name:      entry.Name,
			Category:  entry.Category,
			AppPath:   entry.AppPath,
			Installed: entry.Installed,
		})
	}
	return &clefpb.DetectHostAppsResponse{
		Apps:             pbApps,
		DiscoveryGranted: granted,
	}, nil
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
	out := enrichedToolListToPB(g.cfg.Tools.List())
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opToolsUpgrade(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "upgrading tools requires local native host"); err != nil {
		return nil, err
	}
	if g.cfg.Tools == nil {
		return nil, fmt.Errorf("tools manager not initialized")
	}
	var in clefpb.UpgradeToolRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	plan, err := g.cfg.Tools.ResolveUpgradePlan(in.GetToolId())
	if err != nil {
		return nil, err
	}
	if plan.Method == tools.UpgradeMethodDesktopApp {
		return nil, desktopAppUpgradeRPCError(plan)
	}
	if !plan.Runnable {
		return nil, &RemoteRPCError{
			Code:    clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION,
			Reason:  "TOOL_UPGRADE_UNAVAILABLE",
			I18NKey: "err.failed_precondition",
			Detail:  fmt.Sprintf("tool %s is not installed or has no runnable upgrade channel", plan.Spec.ID),
		}
	}
	if err := g.approveToolUpgrade(ctx, conn, plan); err != nil {
		return nil, err
	}

	_, upgradeErr := g.cfg.Tools.Upgrade(ctx, plan.Spec.ID, func(line string) {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_LOG, "", &clefpb.ToolLogDelta{
			ToolId: plan.Spec.ID, Line: line,
		})
	})
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_LOG, "", &clefpb.ToolLogDelta{
		ToolId: plan.Spec.ID, Done: true, Success: upgradeErr == nil,
	})
	if upgradeErr != nil {
		return nil, upgradeErr
	}
	out := enrichedToolListToPB(g.cfg.Tools.List())
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_TOOLS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) approveToolUpgrade(ctx context.Context, conn *peerConn, plan tools.UpgradePlan) error {
	reply, _, err := g.RequestApproval(ctx, conn, &clefpb.ApprovalRequest{
		ApprovalId:     fmt.Sprintf("ap-tool-upgrade-%d", time.Now().UnixNano()),
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_TOOL_INSTALL,
		RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource: fmt.Sprintf("Upgrade %s (%s)", plan.Spec.Name, plan.Method),
		ImpactScope:    plan.DisplayCmd,
	})
	if err != nil {
		return fmt.Errorf("tool upgrade approval rejected: %w", err)
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_DENY {
		return fmt.Errorf("tool upgrade approval rejected")
	}
	return nil
}

func desktopAppUpgradeRPCError(plan tools.UpgradePlan) error {
	detailErr := &tools.DesktopAppUpgradeError{
		ToolID:          plan.Spec.ID,
		ToolName:        plan.Spec.Name,
		RuntimeOrigin:   plan.Entry.RuntimeOrigin,
		ReleaseNotesURL: plan.Entry.ReleaseNotesURL,
	}
	meta := map[string]string{
		"tool_id":        plan.Spec.ID,
		"upgrade_method": tools.UpgradeMethodDesktopApp,
	}
	if plan.Entry.ReleaseNotesURL != "" {
		meta["release_notes_url"] = plan.Entry.ReleaseNotesURL
	}
	return &RemoteRPCError{
		Code:     clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION,
		Reason:   "DESKTOP_APP_UPGRADE_MANUAL",
		I18NKey:  "err.failed_precondition",
		Detail:   detailErr.Error(),
		Metadata: meta,
	}
}
