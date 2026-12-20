package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/computeruse"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const (
	maxAttachmentUploadBytes    = 10 * 1024 * 1024
	defaultLoadBlocksLimit      = 50
	maxLoadBlocksLimit          = 200
	maxSessionHistoryMessages   = 8
	maxSessionHistoryEntryChars = 1500
	maxSessionHistoryTotalChars = 8000
)

func (g *Gateway) registerAllHandlers() {
	g.registerSessionHandlers()
	g.registerSandboxAndToolHandlers()
	g.registerWorkspaceHandlers()
	g.registerWorktreeHandlers()
	g.registerMaasHandlers()
	g.registerPTYHandlers()
	g.registerConnectorHandlers()
	g.registerOrchestrationHandlers()
	g.registerExtensibilityHandlers()
	g.registerRemoteHandlers()
}

func (g *Gateway) registerSessionHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP] = g.opBootstrap
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_CREATE] = g.opSessionCreate
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_DELETE] = g.opSessionDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_PURGE_ARCHIVED] = g.opSessionPurgeArchived
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_SEND] = g.opSessionSend
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_STOP] = g.opSessionStop
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_COMPACT] = g.opSessionCompact
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_SEARCH] = g.opSessionSearch
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_FORK] = g.opSessionFork
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED] = g.opSessionSetArchived
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_UPLOAD_ATTACHMENT] = g.opSessionUploadAttachment
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS] = g.opSessionLoadBlocks
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_MERGE] = g.opSessionMerge
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_A2UI_ACTION] = g.opSessionA2uiAction
	g.registerRevertHandlers()
}

func (g *Gateway) opBootstrap(_ context.Context, conn *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	resp, err := g.buildBootstrap()
	if err != nil {
		return nil, err
	}
	g.replayPersistedSubagentsToConn(conn)
	return resp, nil
}

func (g *Gateway) buildBootstrap() (*clefpb.BootstrapResponse, error) {
	mode, locale, prefSeq, sessions, _, approvals, tabs, activeTabID, layoutMode := g.snapshotBootstrapMeta()
	profiles := g.listProfilesSortedPB()
	automations := g.listAutomationsSortedPB()
	sbPB, skillsPB, mcpsPB := g.buildBootstrapSandboxAndDiscovery()
	rawTools, toolEntries := g.snapshotBootstrapTools()
	daemonPub, epoch, topicSeqs := g.snapshotBootstrapRuntime()

	return &clefpb.BootstrapResponse{
		DaemonEpoch:          epoch,
		DaemonPublicKeyHex:   daemonPub,
		PermissionMode:       mode,
		Locale:               &clefpb.LocaleSettings{Locale: locale, PrefSeq: prefSeq},
		Sandbox:              sbPB,
		P2P:                  g.p2pStatusSnapshot(),
		Projects:             g.listProjectsPB(),
		Sessions:             sessions,
		Profiles:             profiles,
		Automations:          automations,
		Tools:                toolEntries,
		Approvals:            approvals,
		Clis:                 g.buildBootstrapCLIs(rawTools),
		Skills:               skillsPB,
		McpServers:           mcpsPB,
		Maas:                 g.maasStatePB(),
		WorkspaceTabs:        tabs,
		ActiveWorkspaceTabId: activeTabID,
		TopicSeqs:            topicSeqs,
		WorkspaceLayoutMode:  layoutMode,
		Connector:            g.connectorSnapshotPB(),
	}, nil
}

func (g *Gateway) sessionSnapshot(sessionID string) *clefpb.Session {
	if sessionID == "" {
		return nil
	}
	g.stateMu.RLock()
	sess := g.sessionsMeta[sessionID]
	g.stateMu.RUnlock()
	if sess == nil {
		return nil
	}
	return proto.Clone(sess).(*clefpb.Session)
}

func (g *Gateway) projectMainSessionID(projectID string) string {
	if projectID == "" {
		return ""
	}
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	if proj := g.projectsMeta[projectID]; proj != nil {
		return proj.GetMainSessionId()
	}
	return ""
}

func (g *Gateway) sessionWorktreeBase(projectID string) string {
	safe := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, projectID)
	if safe == "" {
		safe = "default"
	}
	return filepath.Join(g.cfg.SolirHome, "projects", safe, "worktrees")
}

func (g *Gateway) cleanupSessionWorktree(ctx context.Context, sess *clefpb.Session, repoDir string) {
	if sess == nil || sess.GetWorktreeMode() != "worktree" || sess.GetWorktreePath() == "" {
		return
	}
	wtBase := g.sessionWorktreeBase(sess.GetProjectId())
	if err := projects.RemoveWorktreeAndBranch(ctx, repoDir, wtBase, sess.GetWorktreePath(), sess.GetBranch()); err != nil {
		slog.Debug("remove session worktree failed", "sessionId", sess.GetId(), "err", err)
	}
}

func (g *Gateway) snapshotBootstrapMeta() (
	mode clefpb.PermissionMode,
	locale string,
	prefSeq int64,
	sessions []*clefpb.Session,
	profiles []*clefpb.AgentProfile,
	approvals []*clefpb.ApprovalRecord,
	tabs []*clefpb.WorkspaceTab,
	activeTabID string,
	layoutMode string,
) {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	mode = g.permissionMode
	locale = g.locale
	prefSeq = g.localePrefSeq
	sessions = make([]*clefpb.Session, 0, len(g.sessionsMeta))
	for _, s := range g.sessionsMeta {
		sessions = append(sessions, s)
	}
	profiles = make([]*clefpb.AgentProfile, 0, len(g.profiles))
	for _, p := range g.profiles {
		profiles = append(profiles, p)
	}
	approvals = make([]*clefpb.ApprovalRecord, 0, len(g.approvals))
	for _, a := range g.approvals {
		approvals = append(approvals, a)
	}
	tabs = make([]*clefpb.WorkspaceTab, 0, len(g.workspaceTabs))
	for _, t := range g.workspaceTabs {
		tabs = append(tabs, proto.Clone(t).(*clefpb.WorkspaceTab))
	}
	activeTabID = g.activeWorkspaceTabID
	layoutMode = normalizeWorkspaceLayoutMode(g.workspaceLayoutMode)
	return
}

func (g *Gateway) buildBootstrapSandboxAndDiscovery() (
	*clefpb.SandboxSettings,
	[]*clefpb.SkillInfo,
	[]*clefpb.McpServerInfo,
) {
	if g.cfg.Policy == nil {
		return nil, nil, nil
	}
	sbPB := sandboxPolicyToPB(g.cfg.Policy.Snapshot(), g.cfg.UserHome)
	grant, ok := g.cfg.Policy.DiscoveryGrant()
	if !ok {
		return sbPB, nil, nil
	}
	return sbPB, buildBootstrapSkills(g.cfg.UserHome, grant), buildBootstrapMCPs(g.cfg.UserHome, grant)
}

func (g *Gateway) snapshotBootstrapTools() ([]tools.ToolEntry, []*clefpb.ToolEntry) {
	if g.cfg.Tools == nil {
		return nil, nil
	}
	listed := g.cfg.Tools.List()
	return listed.Tools, toolListToPB(listed).GetTools()
}

func (g *Gateway) snapshotBootstrapRuntime() (string, int64, map[int32]int64) {
	daemonPub := ""
	if g.cfg.Trust != nil {
		daemonPub = g.cfg.Trust.DaemonPublicKeyHex()
	}
	var epoch int64
	var topicSeqs map[int32]int64
	if g.cfg.Bus != nil {
		epoch = g.cfg.Bus.PublicationEpoch()
		topicSeqs = g.cfg.Bus.TopicSeqSnapshot()
	}
	return daemonPub, epoch, topicSeqs
}

func (g *Gateway) opSessionCreate(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CreateSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.createSessionInternal(ctx, &in)
}

func (g *Gateway) resolveProfileDefaultTool(profileID, requestedToolID string) string {
	if strings.TrimSpace(requestedToolID) != "" {
		return strings.TrimSpace(requestedToolID)
	}
	pid := strings.TrimSpace(profileID)
	if pid == "" {
		return "claude"
	}
	g.stateMu.RLock()
	prof := g.profiles[pid]
	g.stateMu.RUnlock()
	if prof != nil && strings.TrimSpace(prof.GetDefaultToolId()) != "" {
		return strings.TrimSpace(prof.GetDefaultToolId())
	}
	return "claude"
}

func (g *Gateway) isSSHCreateRequest(in *clefpb.CreateSessionRequest, projectID string) bool {
	if in.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH {
		return true
	}
	return g.sshHostForProject(projectID) != ""
}

func (g *Gateway) createSessionInternal(ctx context.Context, in *clefpb.CreateSessionRequest) (*clefpb.Session, error) {
	projectID := strings.TrimSpace(in.GetProjectId())
	if g.isSSHCreateRequest(in, projectID) {
		return g.createSSHSession(ctx, in)
	}
	if g.isRemoteCreateRequest(in, projectID) {
		return g.createRemoteSessionMeta(in)
	}
	id := fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano())
	title := fallbackStr(in.GetTitle(), "New Session")
	toolID := g.resolveProfileDefaultTool(in.GetAgentProfileId(), in.GetToolId())
	parentID := strings.TrimSpace(in.GetParentSessionId())
	if projectID != "" && parentID == "" && in.GetUseWorktree() {
		parentID = g.projectMainSessionID(projectID)
	}

	var worktreePath, worktreeMode, branch, baseCommit string
	if projectID != "" && !in.GetUseWorktree() {
		worktreeMode = "direct"
	}
	if in.GetUseWorktree() && projectID != "" {
		repoDir := g.ProjectDir(projectID)
		if repoDir == "" {
			return nil, fmt.Errorf("project directory is not configured for %q", projectID)
		}
		var wtErr error
		worktreePath, worktreeMode, branch, baseCommit, wtErr = projects.PrepareSessionWorktree(
			ctx, repoDir, g.sessionWorktreeBase(projectID), id, title,
		)
		if wtErr != nil {
			return nil, wtErr
		}
	}

	sess := &clefpb.Session{
		Id:               id,
		Title:            title,
		ProjectId:        projectID,
		WorktreePath:     worktreePath,
		Branch:           branch,
		BaseCommit:       baseCommit,
		WorktreeMode:     worktreeMode,
		AgentProfileId:   in.GetAgentProfileId(),
		SandboxProfileId: fallbackStr(in.GetSandboxProfileId(), g.activeSandboxProfileID()),
		ParentSessionId:  parentID,
		ToolId:           toolID,
		Model:            strings.TrimSpace(in.GetModel()),
		Effort:           strings.TrimSpace(in.GetEffort()),
		PermissionMode:   g.currentPermissionMode(),
		UpdatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	g.stateMu.Lock()
	g.sessionsMeta[id] = sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, id, sess)
	g.dispatchHook(ctx, projectID, id, clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START, toolID, map[string]any{
		"title":        title,
		"toolId":       toolID,
		"worktreeMode": worktreeMode,
	})
	return sess, nil
}

func (g *Gateway) opSessionDelete(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	g.cfg.Loop.StopSession(sid)
	g.revokeSessionRelayGrants(sid)
	if g.adapters != nil {
		g.adapters.DropSession(sid)
	}
	g.stateMu.Lock()
	removed := g.sessionsMeta[sid]
	delete(g.sessionsMeta, sid)
	g.stateMu.Unlock()
	g.deleteSessionCheckpointsAndSubagents(sid)
	var removedProjectID, removedToolID string
	if removed != nil {
		removedProjectID = removed.GetProjectId()
		removedToolID = removed.GetToolId()
		if removed.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
			g.deleteRemoteSession(ctx, removed)
		} else {
			g.cleanupSessionWorktree(ctx, removed, g.ProjectDir(removedProjectID))
		}
	}
	g.removeSessionStorage(sid)
	g.savePersistedState()
	g.dispatchHook(ctx, removedProjectID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_END, removedToolID, map[string]any{
		"reason": "deleted",
		"toolId": removedToolID,
	})
	return &clefpb.Session{Id: sid}, nil
}

func (g *Gateway) removeSessionStorage(sid string) {
	if g.cfg.Policy != nil {
		if layout, err := g.cfg.Policy.Layout(); err == nil {
			if rmErr := layout.RemoveSession(sid); rmErr != nil {
				slog.Debug("remove session dirs failed", "sessionId", sid, "err", rmErr)
			}
		}
	}
	if g.cfg.Sessions != nil {
		if rmErr := g.cfg.Sessions.DeleteSession(sid); rmErr != nil {
			slog.Debug("delete sessionlog skipped", "sessionId", sid, "err", rmErr)
		}
	}
}

func parsePurgeTargetIDs(raw []string) (map[string]bool, bool) {
	if len(raw) == 0 {
		return nil, true
	}
	targets := make(map[string]bool, len(raw))
	for _, item := range raw {
		sid := strings.TrimSpace(item)
		if sid != "" {
			targets[sid] = true
		}
	}
	return targets, len(targets) > 0
}

func (g *Gateway) collectArchivedForPurge(targets map[string]bool) ([]*clefpb.Session, []string) {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	var removed []*clefpb.Session
	var deletedIDs []string
	for sid, sess := range g.sessionsMeta {
		if !sess.GetArchived() {
			continue
		}
		if targets != nil && !targets[sid] {
			continue
		}
		removed = append(removed, sess)
		deletedIDs = append(deletedIDs, sid)
		delete(g.sessionsMeta, sid)
	}
	return removed, deletedIDs
}

func (g *Gateway) removeSessionsPolicyDirs(sids []string) {
	if g.cfg.Policy == nil {
		return
	}
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		return
	}
	for _, sid := range sids {
		if rmErr := layout.RemoveSession(sid); rmErr != nil {
			slog.Debug("remove session dirs failed", "sessionId", sid, "err", rmErr)
		}
	}
}

func (g *Gateway) removeSessionsStorage(sids []string) {
	g.removeSessionsPolicyDirs(sids)
	if g.cfg.Sessions == nil {
		return
	}
	if rmErr := g.cfg.Sessions.DeleteSessions(sids); rmErr != nil {
		slog.Debug("delete sessionlog batch skipped", "count", len(sids), "err", rmErr)
	}
}

func (g *Gateway) opSessionPurgeArchived(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PurgeArchivedSessionsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	targets, ok := parsePurgeTargetIDs(in.GetSessionIds())
	if !ok {
		return &clefpb.PurgeArchivedSessionsResponse{}, nil
	}
	removed, deletedIDs := g.collectArchivedForPurge(targets)
	if len(deletedIDs) == 0 {
		return &clefpb.PurgeArchivedSessionsResponse{}, nil
	}
	slices.Sort(deletedIDs)
	for _, sess := range removed {
		if g.cfg.Loop != nil {
			g.cfg.Loop.StopSession(sess.GetId())
		}
		g.revokeSessionRelayGrants(sess.GetId())
		g.deleteSessionCheckpointsAndSubagents(sess.GetId())
		g.cleanupSessionWorktree(ctx, sess, g.ProjectDir(sess.GetProjectId()))
	}
	g.removeSessionsStorage(deletedIDs)
	g.savePersistedState()
	for _, sess := range removed {
		g.dispatchHook(ctx, sess.GetProjectId(), sess.GetId(), clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_END, sess.GetToolId(), map[string]any{
			"reason": "purged",
			"toolId": sess.GetToolId(),
		})
	}
	return &clefpb.PurgeArchivedSessionsResponse{DeletedSessionIds: deletedIDs}, nil
}

func (g *Gateway) opSessionSetArchived(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetSessionArchivedRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, fmt.Errorf("session_id is required")
	}
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sid]
	var sess *clefpb.Session
	if ok {
		sess = proto.Clone(orig).(*clefpb.Session)
		sess.Archived = in.GetArchived()
		sess.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sid] = sess
	}
	g.stateMu.Unlock()
	if !ok {
		return nil, fmt.Errorf("session %q not found", sid)
	}
	g.savePersistedState()
	if g.cfg.Sessions != nil {
		if archErr := persistSessionArchivedIfExists(g.cfg.Sessions, sid, in.GetArchived()); archErr != nil {
			slog.Debug("persist session archived skipped", "sessionId", sid, "err", archErr)
		}
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, sess)
	return sess, nil
}

func persistSessionArchivedIfExists(store *sessionlog.Store, sid string, archived bool) error {
	_, err := store.SetSessionArchived(sid, archived)
	return err
}

func (g *Gateway) opSessionStop(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.StopSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := in.GetSessionId()
	sessSnap := g.sessionSnapshot(sid)
	var projID, toolID string
	if sessSnap != nil {
		projID = sessSnap.GetProjectId()
		toolID = sessSnap.GetToolId()
	}
	if hostID := g.sshHostForSession(sid); hostID != "" {
		var resp clefpb.TurnEvent
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_STOP, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	if sess, ok := g.isRemoteSession(sid); ok {
		g.stopRemoteSession(ctx, sess)
		g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT, toolID, map[string]any{"source": "remote_stop"})
		return &clefpb.TurnEvent{SessionId: sid}, nil
	}
	g.cfg.Loop.StopSession(sid)
	if g.adapters != nil {
		if err := g.adapters.Interrupt(sid); err != nil {
			slog.Debug("adapter interrupt skipped", "sessionId", sid, "err", err)
		}
	}
	g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT, toolID, map[string]any{"source": "session_stop"})
	return &clefpb.TurnEvent{SessionId: sid}, nil
}

func (g *Gateway) opSessionCompact(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CompactSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	projID, toolID := g.resolveSessionProjectAndTool(sid)
	if blocked, reason := g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_COMPACT, toolID, map[string]any{"toolId": toolID}); blocked {
		return nil, hookBlockedError(reason)
	}
	if g.adapters != nil {
		if err := g.adapters.CompactThread(ctx, sid); err == nil {
			g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT, toolID, map[string]any{"toolId": toolID, "source": "adapter"})
			return &clefpb.TurnEvent{SessionId: sid, Status: "compacted"}, nil
		}
	}
	summary := g.buildCompactionSummary(sid)
	g.emitGatewayCompactionNotice(sid, summary)
	g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT, toolID, map[string]any{"toolId": toolID, "source": "gateway"})
	return &clefpb.TurnEvent{SessionId: sid, Status: "compacted"}, nil
}

func (g *Gateway) buildCompactionSummary(sid string) string {
	const defaultMsg = "Earlier conversation context was compacted to preserve context window."
	if g.cfg.Sessions == nil {
		return defaultMsg
	}
	events, err := g.cfg.Sessions.Replay(sid, 0)
	if err != nil || len(events) == 0 {
		return defaultMsg
	}
	events = sliceEventsFromLatestCompaction(events)
	lines := summarizeEventsForCompaction(events, g.sessionToolFallback(sid))
	if len(lines) == 0 {
		return defaultMsg
	}
	return "Compacted conversation summary:\n" + strings.Join(lines, "\n")
}

func summarizeEventsForCompaction(events []sessionlog.EventEnvelope, fallbackTool string) []string {
	var lines []string
	const maxLines = 16
	const maxLineRunes = 160
	totalBytes := 0
	const maxSummaryBytes = 2400
	for _, ev := range events {
		if ev.Type == "session.compacted" {
			lines = appendCompactedCarryover(lines, ev, maxSummaryBytes)
			continue
		}
		if ev.BlockKind != sessionlog.BlockText && ev.BlockKind != sessionlog.BlockToolCall {
			continue
		}
		blk, ok := envelopeToStreamBlock(ev, fallbackTool)
		if !ok {
			continue
		}
		snippet := truncateHistoryEntry(strings.ReplaceAll(blk.GetContent(), "\n", " "), maxLineRunes)
		if snippet == "" {
			continue
		}
		line := "- " + compactRoleTag(blk) + ": " + snippet
		if totalBytes+len(line) > maxSummaryBytes {
			break
		}
		lines = append(lines, line)
		totalBytes += len(line)
		if len(lines) >= maxLines {
			lines = lines[len(lines)-maxLines:]
		}
	}
	return lines
}

func appendCompactedCarryover(lines []string, ev sessionlog.EventEnvelope, maxBytes int) []string {
	var payload map[string]any
	if err := json.Unmarshal(ev.Payload, &payload); err != nil {
		return lines
	}
	raw, _ := payload["content"].(string)
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxBytes {
		return lines
	}
	return append(lines, trimmed)
}

func compactRoleTag(blk *clefpb.StreamBlock) string {
	if blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL {
		return "Tool"
	}
	if blk.GetRole() == clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER {
		return "User"
	}
	return "Assistant"
}

func (g *Gateway) emitGatewayCompactionNotice(sid, summary string) {
	blk := &clefpb.StreamBlock{
		Id:        fmt.Sprintf("blk-compact-%d", time.Now().UTC().UnixNano()),
		SessionId: sid,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE,
		Title:     "Context compacted",
		Content:   summary,
		Streaming: false,
		Meta:      &clefpb.StreamBlockMeta{ToolKind: compactionToolKind},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sid, blk)
	if g.cfg.Sessions == nil {
		return
	}
	if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
		SessionID: sid,
		Type:      "session.compacted",
		BlockID:   blk.GetId(),
		BlockKind: sessionlog.BlockNotice,
		Payload:   buildStreamBlockLogPayload(blk, ""),
	}); err != nil {
		slog.Debug("append compact notice failed", "sessionId", sid, "err", err)
	}
}

func (g *Gateway) opSessionSearch(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionSearchRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	if g.cfg.Sessions == nil {
		return &clefpb.SessionSearchResponse{}, nil
	}
	limit := int(in.GetLimit())
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}
	hits, err := g.cfg.Sessions.SearchSessionsWithSnippets(in.GetQuery(), limit)
	if err != nil {
		return nil, err
	}
	out := make([]*clefpb.SessionSearchHit, 0, len(hits))
	for _, hit := range hits {
		title := hit.Summary.Title
		cli := hit.Summary.CLI
		if sess := g.sessionSnapshot(hit.Summary.ID); sess != nil {
			if strings.TrimSpace(sess.GetTitle()) != "" {
				title = sess.GetTitle()
			}
			if strings.TrimSpace(sess.GetToolId()) != "" {
				cli = sess.GetToolId()
			}
		}
		out = append(out, &clefpb.SessionSearchHit{
			SessionId:     hit.Summary.ID,
			Title:         g.scrubber.ScrubString(title),
			Cli:           cli,
			Snippet:       g.scrubber.ScrubString(hit.Snippet),
			UpdatedAtUnix: hit.Summary.UpdatedAt.UTC().Unix(),
		})
	}
	return &clefpb.SessionSearchResponse{Hits: out}, nil
}

func (g *Gateway) opSessionFork(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ForkSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	orig := g.sessionSnapshot(in.GetSessionId())
	if orig == nil {
		return nil, fmt.Errorf("session %q not found", in.GetSessionId())
	}
	forkID := fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano())
	forkTitle := orig.GetTitle() + " (Fork)"
	wtPath, wtMode, branch, baseCommit, wtErr := g.resolveForkWorktree(ctx, orig, &in, forkID, forkTitle)
	if wtErr != nil {
		return nil, wtErr
	}
	fork := &clefpb.Session{
		Id:               forkID,
		Title:            forkTitle,
		ProjectId:        orig.GetProjectId(),
		WorktreePath:     wtPath,
		Branch:           branch,
		BaseCommit:       baseCommit,
		WorktreeMode:     wtMode,
		AgentProfileId:   orig.GetAgentProfileId(),
		SandboxProfileId: orig.GetSandboxProfileId(),
		ParentSessionId:  orig.GetId(),
		ToolId:           orig.GetToolId(),
		Model:            orig.GetModel(),
		Effort:           orig.GetEffort(),
		PermissionMode:   orig.GetPermissionMode(),
		UpdatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	g.copySessionEventsUpToSeq(orig, forkID, in.GetUpToSeq())
	g.stateMu.Lock()
	g.sessionsMeta[forkID] = fork
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, forkID, fork)
	g.dispatchHook(ctx, orig.GetProjectId(), forkID, clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START, orig.GetToolId(), map[string]any{
		"title":           forkTitle,
		"toolId":          orig.GetToolId(),
		"parentSessionId": orig.GetId(),
		"forked":          true,
	})
	return fork, nil
}

func (g *Gateway) resolveForkWorktree(
	ctx context.Context,
	orig *clefpb.Session,
	in *clefpb.ForkSessionRequest,
	forkID, forkTitle string,
) (string, string, string, string, error) {
	mode := strings.ToLower(strings.TrimSpace(in.GetWorktreeMode()))
	if mode == "same_worktree" {
		return orig.GetWorktreePath(), orig.GetWorktreeMode(), orig.GetBranch(), orig.GetBaseCommit(), nil
	}
	wantNew := in.GetNewWorktree() || mode == "new_worktree"
	if !wantNew || orig.GetProjectId() == "" {
		return "", "", "", "", nil
	}
	repoDir := g.ProjectDir(orig.GetProjectId())
	return projects.PrepareSessionWorktree(ctx, repoDir, g.sessionWorktreeBase(orig.GetProjectId()), forkID, forkTitle)
}

func (g *Gateway) opSessionMerge(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.MergeSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.mergeSessionInternal(ctx, &in)
}

func (g *Gateway) mergeSessionInternal(ctx context.Context, in *clefpb.MergeSessionRequest) (*clefpb.MergeSessionResponse, error) {
	sid := strings.TrimSpace(in.GetSessionId())
	sess := g.sessionSnapshot(sid)
	if sess == nil {
		return nil, fmt.Errorf("session %q not found", sid)
	}
	if sess.GetProjectId() == "" || sess.GetWorktreeMode() != "worktree" || sess.GetWorktreePath() == "" {
		return nil, fmt.Errorf("session %q is not an isolated worktree thread", sid)
	}
	if status := g.sessionStatus(sid); status == "running" || status == "waiting_approval" {
		return nil, fmt.Errorf("cannot merge active thread %q while status is %q", sid, status)
	}
	repoDir := g.ProjectDir(sess.GetProjectId())
	commitMsg := fallbackStr(in.GetCommitMessage(), fmt.Sprintf("solir: merge %s", sess.GetTitle()))
	res, err := projects.MergeWorktreeIntoProject(ctx, repoDir, sess.GetWorktreePath(), sess.GetBranch(), sess.GetBaseCommit(), commitMsg)
	if err != nil {
		return nil, err
	}
	if res.Merged {
		g.applyMergedSessionState(ctx, sess, repoDir, in.GetCleanupWorktree())
	}
	return &clefpb.MergeSessionResponse{
		SessionId:     sid,
		Merged:        res.Merged,
		TargetBranch:  res.TargetBranch,
		Detail:        res.Detail,
		ConflictFiles: res.ConflictFiles,
	}, nil
}

func (g *Gateway) applyMergedSessionState(ctx context.Context, sess *clefpb.Session, repoDir string, cleanup bool) {
	if cleanup {
		g.cleanupSessionWorktree(ctx, sess, repoDir)
	}
	nowStr := time.Now().UTC().Format(time.RFC3339)
	g.stateMu.Lock()
	orig, ok := g.sessionsMeta[sess.GetId()]
	var updated *clefpb.Session
	if ok {
		updated = proto.Clone(orig).(*clefpb.Session)
		updated.UpdatedAt = nowStr
		if cleanup {
			updated.Archived = true
			updated.WorktreePath = ""
		} else {
			updated.BaseCommit = projects.ResolveGitHead(ctx, repoDir)
		}
		g.sessionsMeta[sess.GetId()] = updated
	}
	g.stateMu.Unlock()
	if updated == nil {
		return
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, updated.GetId(), updated)
}

func (g *Gateway) opSessionSend(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SendPromptRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := fallbackStr(in.GetSessionId(), "sess-default")
	prompt := strings.TrimSpace(in.GetPrompt())
	if prompt == "" {
		return nil, fmt.Errorf("prompt is required")
	}
	if hostID := g.sshHostForSession(sid); hostID != "" {
		var resp clefpb.TurnEvent
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	if sess, ok := g.isRemoteSession(sid); ok {
		return g.sendRemoteSessionPrompt(ctx, sess, &in)
	}
	toolID := fallbackStr(in.GetToolId(), "claude")
	g.ensureSessionMetaExists(sid, in.GetProjectId(), toolID, prompt)
	if conn != nil {
		g.deactivateReturnRouteOnLocalTakeover(sid)
	}
	g.maybeAutoNameSession(sid, prompt)
	hookProjectID := resolveCodexTurnProjectID(g, sid, in.GetProjectId())
	if blocked, reason := g.dispatchHook(ctx, hookProjectID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT, toolID, map[string]any{
		"prompt": prompt,
		"toolId": toolID,
		"model":  in.GetModel(),
	}); blocked {
		return nil, hookBlockedError(reason)
	}
	g.setSessionRunPreference(sid, toolID, in.GetModel(), in.GetEffort())
	g.syncSessionRuntimeSelection(sid, toolID, in.GetModel(), in.GetEffort())
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())
	userSeq := g.recordSessionSendPromptAndCheckpoint(ctx, sid, hookProjectID, runID, toolID, prompt, in.GetIdempotencyKey())

	reqSnap := proto.Clone(&in).(*clefpb.SendPromptRequest)
	effectivePrompt := g.resetWaveBudgetAndCoalesceWakeups(sid, prompt)
	runParentCtx := context.WithoutCancel(ctx)
	go func() {
		if submitErr := g.cfg.Loop.Submit(runParentCtx, sid, func(runCtx context.Context) error {
			return g.executeAgentTurn(runCtx, conn, sid, runID, toolID, effectivePrompt, reqSnap)
		}); submitErr != nil {
			slog.Debug("session loop submit ended", "sessionId", sid, "runId", runID, "err", submitErr)
		}
	}()

	return &clefpb.SendPromptResponse{RunId: runID, UserEventSeq: userSeq}, nil
}

func (g *Gateway) recordSessionSendPromptAndCheckpoint(
	ctx context.Context,
	sid, projectID, runID, toolID, prompt, idempotencyKey string,
) int64 {
	treeSHA, workDir, hasGit := g.captureInitialTurnCheckpoint(ctx, sid, projectID, runID)
	scrubbedPrompt := g.scrubber.ScrubString(prompt)
	nowStr := time.Now().UTC().Format(time.RFC3339)
	var userSeq int64
	var duplicate bool

	if g.cfg.Sessions != nil {
		title := ""
		if sess := g.sessionSnapshot(sid); sess != nil {
			title = sess.GetTitle()
		}
		env, dup, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID:      sid,
			Title:          title,
			ProjectID:      projectID,
			CLI:            toolID,
			Type:           "chat.prompt",
			BlockID:        "blk-u-" + runID,
			BlockKind:      sessionlog.BlockText,
			IdempotencyKey: idempotencyKey,
			Payload: map[string]any{
				"role":             "user",
				"content":          scrubbedPrompt,
				"turnId":           runID,
				"checkpointId":     runID,
				"hasGitCheckpoint": hasGit,
			},
		})
		if err == nil {
			userSeq = env.Seq
			duplicate = dup
		}
	}
	if duplicate {
		return userSeq
	}

	g.recordSessionCheckpoint(persistedCheckpoint{
		CheckpointID: runID,
		SessionID:    sid,
		UserEventSeq: userSeq,
		TreeSHA:      treeSHA,
		WorkDir:      workDir,
		Prompt:       scrubbedPrompt,
		CreatedAt:    nowStr,
	})
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sid, &clefpb.StreamBlock{
		Id:        "blk-u-" + runID,
		SessionId: sid,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT,
		ToolId:    toolID,
		Content:   scrubbedPrompt,
		Streaming: false,
		Meta: &clefpb.StreamBlockMeta{
			TurnId:           runID,
			CheckpointId:     runID,
			EventSeq:         userSeq,
			HasGitCheckpoint: hasGit,
			IdempotencyKey:   idempotencyKey,
		},
		CreatedAt: nowStr,
	})
	return userSeq
}

func (g *Gateway) opSessionUploadAttachment(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.UploadAttachmentRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if len(in.GetContent()) == 0 {
		return nil, errors.New("attachment content is required")
	}
	if len(in.GetContent()) > maxAttachmentUploadBytes {
		return nil, fmt.Errorf("attachment exceeds max size of %d bytes", maxAttachmentUploadBytes)
	}
	if g.cfg.Sessions == nil {
		return nil, errors.New("sessionlog unavailable")
	}
	sid := fallbackStr(in.GetSessionId(), "default")
	digest, uri, err := g.cfg.Sessions.StoreAttachment(sid, in.GetContent())
	if err != nil {
		return nil, err
	}
	return &clefpb.UploadAttachmentResponse{
		Path:      uri,
		Sha256:    digest,
		SizeBytes: uint64(len(in.GetContent())),
	}, nil
}

func (g *Gateway) opSessionLoadBlocks(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.LoadSessionBlocksRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	if hostID := g.sshHostForSession(sid); hostID != "" {
		var resp clefpb.LoadSessionBlocksResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	if sess, ok := g.isRemoteSession(sid); ok {
		return g.loadRemoteSessionBlocks(ctx, sess, &in)
	}
	limit := int(in.GetLimit())
	if limit <= 0 {
		limit = defaultLoadBlocksLimit
	}
	if limit > maxLoadBlocksLimit {
		limit = maxLoadBlocksLimit
	}
	if g.cfg.Sessions == nil {
		return &clefpb.LoadSessionBlocksResponse{SessionId: sid}, nil
	}
	events, err := g.cfg.Sessions.Replay(sid, 0)
	if err != nil {
		return nil, err
	}
	return paginateSessionEvents(sid, events, in.GetBeforeSeq(), limit, g.sessionToolFallback(sid)), nil
}

func (g *Gateway) sessionToolFallback(sid string) string {
	if sess := g.sessionSnapshot(sid); sess != nil {
		return sess.GetToolId()
	}
	return ""
}

type sequencedBlock struct {
	seq   int64
	block *clefpb.StreamBlock
}

func paginateSessionEvents(sid string, events []sessionlog.EventEnvelope, beforeSeq int64, limit int, fallbackToolID string) *clefpb.LoadSessionBlocksResponse {
	var latestSeq int64
	filtered := make([]sequencedBlock, 0, len(events))
	for _, ev := range events {
		if ev.Seq > latestSeq {
			latestSeq = ev.Seq
		}
		if beforeSeq > 0 && ev.Seq >= beforeSeq {
			continue
		}
		blk, ok := envelopeToStreamBlock(ev, fallbackToolID)
		if !ok {
			continue
		}
		filtered = append(filtered, sequencedBlock{seq: ev.Seq, block: blk})
	}
	hasMore := len(filtered) > limit
	start := 0
	if hasMore {
		start = len(filtered) - limit
	}
	page := filtered[start:]
	blocks := make([]*clefpb.StreamBlock, 0, len(page))
	for _, item := range page {
		blocks = append(blocks, item.block)
	}
	var nextBefore int64
	if hasMore && len(page) > 0 {
		nextBefore = page[0].seq
	}
	return &clefpb.LoadSessionBlocksResponse{
		SessionId:     sid,
		Blocks:        blocks,
		NextBeforeSeq: nextBefore,
		HasMore:       hasMore,
		LatestSeq:     latestSeq,
	}
}

func resolveEnvelopeRole(roleStr, evType string) clefpb.StreamBlockRole {
	if roleStr == "user" || evType == "chat.prompt" {
		return clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER
	}
	if roleStr == "system" {
		return clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM
	}
	return clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT
}

func unwrapPersistedAssistantContent(role clefpb.StreamBlockRole, kind sessionlog.StreamBlockKind, toolID, content string) string {
	if role != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT || kind != sessionlog.BlockText {
		return content
	}
	trimmed := strings.TrimSpace(content)
	if !strings.HasPrefix(trimmed, "{") {
		return content
	}
	cli := fallbackStr(toolID, "agy")
	if parsed, ok := parseClaudeStyleJSON(cli, "", trimmed); ok && parsed.Text != "" {
		return parsed.Text
	}
	return content
}

func payloadString(payload map[string]any, key string) string {
	val, _ := payload[key].(string)
	return val
}

func payloadInt64(payload map[string]any, key string) int64 {
	raw, ok := payload[key]
	if !ok {
		return 0
	}
	switch v := raw.(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	default:
		return 0
	}
}

func payloadInt32(payload map[string]any, key string) int32 {
	v := payloadInt64(payload, key)
	if v > math.MaxInt32 {
		return math.MaxInt32
	}
	if v < math.MinInt32 {
		return math.MinInt32
	}
	return int32(v)
}

func payloadBool(payload map[string]any, key string) bool {
	if b, ok := payload[key].(bool); ok {
		return b
	}
	if s, ok := payload[key].(string); ok {
		return strings.EqualFold(s, "true")
	}
	return false
}

func hasNonEmptyMeta(meta *clefpb.StreamBlockMeta) bool {
	for _, flag := range []bool{
		meta.GetDurationMs() > 0,
		meta.GetAdded() > 0,
		meta.GetDeleted() > 0,
		meta.GetHasExitCode(),
		meta.GetIsError(),
		meta.GetEventSeq() > 0,
		meta.GetHasGitCheckpoint(),
	} {
		if flag {
			return true
		}
	}
	for _, s := range []string{
		meta.GetAttachmentUri(),
		meta.GetFilePath(),
		meta.GetSurfaceId(),
		meta.GetCatalogId(),
		meta.GetProtocolVersion(),
		meta.GetTurnId(),
		meta.GetPhase(),
		meta.GetCommand(),
		meta.GetCwd(),
		meta.GetToolKind(),
		meta.GetToolStatus(),
		meta.GetModel(),
		meta.GetCheckpointId(),
		meta.GetIdempotencyKey(),
	} {
		if s != "" {
			return true
		}
	}
	return false
}

func buildEnvelopeBlockMeta(ev sessionlog.EventEnvelope, payload map[string]any) *clefpb.StreamBlockMeta {
	attachmentURI := ev.AttachmentURI
	if attachmentURI == "" {
		attachmentURI = payloadString(payload, "attachmentUri")
	}
	eventSeq := payloadInt64(payload, "eventSeq")
	if eventSeq <= 0 {
		eventSeq = ev.Seq
	}
	meta := &clefpb.StreamBlockMeta{
		AttachmentUri:    attachmentURI,
		FilePath:         payloadString(payload, "filePath"),
		Command:          payloadString(payload, "command"),
		Cwd:              payloadString(payload, "cwd"),
		TurnId:           payloadString(payload, "turnId"),
		Phase:            payloadString(payload, "phase"),
		ToolKind:         payloadString(payload, "toolKind"),
		ToolStatus:       payloadString(payload, "toolStatus"),
		Model:            payloadString(payload, "model"),
		DurationMs:       payloadInt64(payload, "durationMs"),
		Added:            payloadInt32(payload, "added"),
		Deleted:          payloadInt32(payload, "deleted"),
		ExitCode:         payloadInt32(payload, "exitCode"),
		HasExitCode:      payloadBool(payload, "hasExitCode"),
		IsError:          payloadBool(payload, "isError"),
		SurfaceId:        payloadString(payload, "surfaceId"),
		CatalogId:        payloadString(payload, "catalogId"),
		ProtocolVersion:  payloadString(payload, "protocolVersion"),
		CheckpointId:     payloadString(payload, "checkpointId"),
		EventSeq:         eventSeq,
		HasGitCheckpoint: payloadBool(payload, "hasGitCheckpoint"),
		IdempotencyKey:   ev.IdempotencyKey,
	}
	if !hasNonEmptyMeta(meta) {
		return nil
	}
	return meta
}

func envelopeToStreamBlock(ev sessionlog.EventEnvelope, fallbackToolID string) (*clefpb.StreamBlock, bool) {
	var payload map[string]any
	if len(ev.Payload) > 0 {
		if err := json.Unmarshal(ev.Payload, &payload); err != nil {
			payload = nil
		}
	}
	content, _ := payload["content"].(string)
	roleStr, _ := payload["role"].(string)
	title, _ := payload["title"].(string)
	toolID, _ := payload["cli"].(string)
	if toolID == "" {
		toolID = fallbackToolID
	}
	role := resolveEnvelopeRole(roleStr, ev.Type)
	content = unwrapPersistedAssistantContent(role, ev.BlockKind, toolID, content)
	id := ev.BlockID
	if id == "" {
		id = fmt.Sprintf("blk-seq-%d", ev.Seq)
	}
	return &clefpb.StreamBlock{
		Id:        id,
		SessionId: ev.SessionID,
		Role:      role,
		Kind:      sessionBlockKindToPB(ev.BlockKind),
		ToolId:    toolID,
		Title:     title,
		Content:   content,
		Streaming: false,
		Meta:      buildEnvelopeBlockMeta(ev, payload),
		CreatedAt: ev.CreatedAt.UTC().Format(time.RFC3339),
	}, true
}

func sessionBlockKindToPB(k sessionlog.StreamBlockKind) clefpb.StreamBlockKind {
	switch k {
	case sessionlog.BlockThinking:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING
	case sessionlog.BlockToolCall:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL
	case sessionlog.BlockDiff:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF
	case sessionlog.BlockApproval:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_APPROVAL
	case sessionlog.BlockArtifact:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_ARTIFACT
	case sessionlog.BlockNotice:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE
	case sessionlog.BlockA2UI:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_A2UI
	default:
		return clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT
	}
}

func (g *Gateway) resolveAttachmentUploadDir(sid string) string {
	if g.cfg.Policy != nil {
		if layout, err := g.cfg.Policy.Layout(); err == nil && layout != nil {
			if _, _, artifactsDir, dirErr := layout.EnsureSessionDirs(sid); dirErr == nil {
				return filepath.Join(artifactsDir, "uploads")
			}
		}
	}
	return filepath.Join(g.cfg.SolirHome, "uploads", sid)
}

func (g *Gateway) resolveSessionProjectAndTool(sid string) (string, string) {
	sess := g.sessionSnapshot(sid)
	if sess == nil {
		return "", ""
	}
	return sess.GetProjectId(), sess.GetToolId()
}

func (g *Gateway) authorizeAgentTurn(
	ctx context.Context,
	conn *peerConn,
	sessionID, runID, prompt string,
	sendReq *clefpb.SendPromptRequest,
	skipApproval bool,
) error {
	if skipApproval || !g.needsTurnApproval(sessionID) {
		return nil
	}
	apProjectID := sendReq.GetProjectId()
	if apProjectID == "" {
		if sessSnap := g.sessionSnapshot(sessionID); sessSnap != nil {
			apProjectID = sessSnap.GetProjectId()
		}
	}
	reply, _, err := g.RequestApproval(ctx, conn, &clefpb.ApprovalRequest{
		ApprovalId:              "ap-" + runID,
		RunId:                   runID,
		SessionId:               sessionID,
		ProjectId:               apProjectID,
		Kind:                    clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:               clefpb.RiskLevel_RISK_LEVEL_HIGH,
		TargetResource:          prompt,
		ImpactScope:             "Strict permission mode requires approval before starting agent turn",
		AllowRememberForProject: false,
	})
	if err == nil && reply.GetGrantScope() != clefpb.GrantScope_GRANT_SCOPE_DENY {
		return nil
	}
	g.setSessionRunStatus(sessionID, "failed")
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, sessionID, &clefpb.TurnEvent{
		SessionId: sessionID, RunId: runID, Error: "approval rejected",
	})
	if err != nil {
		return fmt.Errorf("approval rejected: %w", err)
	}
	return errors.New("approval rejected")
}

func (g *Gateway) executeAgentTurn(ctx context.Context, conn *peerConn, sessionID, runID, toolID, prompt string, sendReq *clefpb.SendPromptRequest) error {
	return g.executeAgentTurnInternal(ctx, conn, sessionID, runID, toolID, prompt, sendReq, false)
}

func (g *Gateway) executeAgentTurnInternal(ctx context.Context, conn *peerConn, sessionID, runID, toolID, prompt string, sendReq *clefpb.SendPromptRequest, skipApproval bool) error {
	defer g.revokeSessionRelayGrants(sessionID)
	turnStart := time.Now()
	g.setSessionRunStatus(sessionID, "running")
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_STARTED, sessionID, &clefpb.TurnEvent{
		SessionId: sessionID, RunId: runID,
	})

	if err := g.authorizeAgentTurn(ctx, conn, sessionID, runID, prompt, sendReq, skipApproval); err != nil {
		return err
	}

	projectID := resolveCodexTurnProjectID(g, sessionID, sendReq.GetProjectId())
	if blocked, reason := g.dispatchHook(ctx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_MODEL_REQUEST, toolID, map[string]any{
		"runId":  runID,
		"toolId": toolID,
		"model":  sendReq.GetModel(),
		"prompt": prompt,
	}); blocked {
		g.failBlockedAgentTurn(sessionID, runID, reason, turnStart)
		return hookBlockedError(reason)
	}

	blockID := "blk-a-" + runID
	if !g.shouldUseStructuredAdapter(toolID) {
		g.emitFallbackTurnStartedBlock(sessionID, runID, blockID, toolID)
	}

	g.refreshTurnGitCheckpoint(ctx, sessionID, projectID, runID, prompt)
	parsedOut, streamedText, execErr := g.dispatchAgentTurnBackend(ctx, conn, sessionID, runID, blockID, toolID, prompt, sendReq)
	scrubbed := g.scrubber.ScrubString(parsedOut.Text)
	g.setSessionLastOutput(sessionID, scrubbed)
	if !streamedText {
		g.completeFallbackAssistantBlock(sessionID, runID, blockID, toolID, scrubbed)
	}
	errMsg, finalStatus := g.finalizeTurnOutcome(sessionID, execErr)
	durationMs := max(time.Since(turnStart).Milliseconds(), 1)
	g.setSessionRunStatus(sessionID, finalStatus)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, sessionID, &clefpb.TurnEvent{
		SessionId:  sessionID,
		RunId:      runID,
		Error:      errMsg,
		Usage:      parsedOut.Usage,
		DurationMs: durationMs,
		Status:     finalStatus,
	})
	g.dispatchTurnCompletionHooks(ctx, projectID, sessionID, runID, toolID, sendReq.GetModel(), finalStatus, errMsg, durationMs, execErr)
	if execErr == nil {
		g.drainNextQueuedMessage(conn, sessionID)
	}
	return execErr
}

func (g *Gateway) failBlockedAgentTurn(sessionID, runID, reason string, turnStart time.Time) {
	g.setSessionRunStatus(sessionID, "failed")
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED, sessionID, &clefpb.TurnEvent{
		SessionId:  sessionID,
		RunId:      runID,
		Error:      reason,
		DurationMs: max(time.Since(turnStart).Milliseconds(), 1),
		Status:     "failed",
	})
}

func (g *Gateway) emitFallbackTurnStartedBlock(sessionID, runID, blockID, toolID string) {
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, sessionID, &clefpb.StreamBlock{
		Id: blockID, SessionId: sessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: toolID, Streaming: true,
		Meta:      &clefpb.StreamBlockMeta{TurnId: runID, Phase: defaultFinalAnswerPhase},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
}

func (g *Gateway) finalizeTurnOutcome(sessionID string, execErr error) (string, string) {
	if execErr != nil {
		return execErr.Error(), "failed"
	}
	g.incrementSessionProfileCompletedCount(sessionID)
	return "", "done"
}

func (g *Gateway) dispatchTurnCompletionHooks(
	ctx context.Context,
	projectID, sessionID, runID, toolID, model, finalStatus, errMsg string,
	durationMs int64,
	execErr error,
) {
	postCtx := context.WithoutCancel(ctx)
	payload := map[string]any{
		"runId":      runID,
		"toolId":     toolID,
		"model":      model,
		"status":     finalStatus,
		"error":      errMsg,
		"durationMs": durationMs,
	}
	g.dispatchHook(postCtx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_MODEL_REQUEST, toolID, payload)
	if errors.Is(execErr, context.Canceled) {
		g.dispatchHook(postCtx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT, toolID, payload)
	}
	g.dispatchHook(postCtx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_STOP, toolID, payload)
}

func (g *Gateway) completeFallbackAssistantBlock(sessionID, runID, blockID, toolID, scrubbed string) {
	extracted := extractA2uiFromCLIOutput(scrubbed)
	prose := extracted.Prose
	if prose != "" {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, sessionID, &clefpb.ItemDelta{
			SessionId: sessionID, BlockId: blockID, Delta: prose,
		})
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sessionID, &clefpb.StreamBlock{
		Id: blockID, SessionId: sessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: toolID, Content: prose, Streaming: false,
		Meta:      &clefpb.StreamBlockMeta{TurnId: runID, Phase: defaultFinalAnswerPhase},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	if g.cfg.Sessions != nil && (strings.TrimSpace(prose) != "" || len(extracted.Surfaces) == 0) {
		if _, _, appendErr := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: sessionID, CLI: toolID, Type: "item.completed", BlockID: blockID,
			BlockKind: sessionlog.BlockText,
			Payload: map[string]string{
				"content": prose,
				"cli":     toolID,
				"turnId":  runID,
				"phase":   defaultFinalAnswerPhase,
			},
		}); appendErr != nil {
			slog.Debug("append item.completed failed", "sessionId", sessionID, "err", appendErr)
		}
	}
	if len(extracted.Surfaces) > 0 {
		g.emitA2uiSurfaceBlocks(sessionID, runID, toolID, extracted.Surfaces)
	}
}

func (g *Gateway) dispatchAgentTurnBackend(
	ctx context.Context,
	conn *peerConn,
	sessionID, runID, blockID, toolID, prompt string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, error) {
	if g.toolExecHook != nil {
		out, err := g.toolExecHook(ctx, sessionID, runID, toolID, prompt, sendReq)
		return out, false, err
	}
	if g.shouldUseStructuredAdapter(toolID) {
		return g.runStructuredTurn(ctx, conn, sessionID, runID, blockID, toolID, prompt, sendReq)
	}
	out, err := g.runSandboxedTool(ctx, sessionID, runID, toolID, prompt, sendReq)
	return out, false, err
}

func (g *Gateway) mergeCoordinatorForRun(
	sessionID, toolID, systemPrompt string,
	mcpServers map[string]any,
) (coordRunConfig, string, map[string]any) {
	coordCfg, coordMCP, coordErr := g.prepareCoordinatorForRun(sessionID)
	if coordErr != nil {
		slog.Debug("prepare coordinator mcp skipped", "sessionId", sessionID, "err", coordErr)
	}
	if len(coordMCP) > 0 {
		if mcpServers == nil {
			mcpServers = make(map[string]any, len(coordMCP))
		}
		maps.Copy(mcpServers, coordMCP)
	}
	if coordCfg.SystemPrompt != "" {
		promptBlock := buildCoordinatorPromptForCLI(toolID, coordCfg)
		coordCfg.SystemPrompt = promptBlock
		if systemPrompt != "" {
			systemPrompt = promptBlock + "\n\n" + systemPrompt
		} else {
			systemPrompt = promptBlock
		}
	}
	return coordCfg, systemPrompt, mcpServers
}

func (g *Gateway) runSandboxedTool(ctx context.Context, sessionID, runID, toolID, prompt string, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		return parsedCLIOutput{}, err
	}
	attachments, err := g.resolveValidatedAttachments(sessionID, sendReq.GetAttachments(), layout)
	if err != nil {
		return parsedCLIOutput{}, err
	}
	ep, baseMCPs := g.prepareComputerUseForRun()
	systemPrompt, mcpServers, mountedEnv, mountedGrants := g.resolveMountedRunContextWithGrants(sendReq.GetMountedSkills(), sendReq.GetMountedMcps(), baseMCPs)
	if profilePrompt := g.resolveSessionAgentProfilePrompt(sessionID); profilePrompt != "" {
		systemPrompt = combinePromptSections(profilePrompt, systemPrompt)
	}
	skillPrompt := appendBuiltinA2UISkillPrompt(systemPrompt)
	systemPrompt = skillPrompt
	coordCfg, systemPrompt, mcpServers := g.mergeCoordinatorForRun(sessionID, toolID, systemPrompt, mcpServers)
	prep, err := isolation.PrepareEphemeralRun(isolation.AgentRunSpec{
		RunID:        runID,
		SolirHome:    layout.Root,
		CLI:          toolID,
		MCPServers:   mcpServers,
		SystemPrompt: systemPrompt,
	})
	if err != nil {
		return parsedCLIOutput{}, err
	}
	binPath := g.resolveToolBinary(toolID)
	if binPath == "" {
		return parsedCLIOutput{
			Text: fmt.Sprintf("Tool %q is not installed yet. Open Settings -> Agent Isolation to scan or install via standard presets.", toolID),
		}, nil
	}
	snap := g.cfg.Policy.Snapshot()
	profileID := g.resolveSessionSandboxProfileID(sessionID, snap)
	userPrompt := appendAttachmentsToPrompt(prompt, attachments)
	if history := g.buildRecentSessionHistoryContext(sessionID, runID); history != "" {
		userPrompt = history + "\n\n[Current User Request]\n" + userPrompt
	}
	fullPrompt := prependNonClaudePromptContext(toolID, userPrompt, coordCfg.SystemPrompt, skillPrompt)
	args := append(append([]string(nil), prep.CLIArgs...), buildToolPromptArgs(toolID, fullPrompt, sendReq.GetModel(), sendReq.GetEffort(), attachments)...)
	envOverlay := buildToolEnvOverlay(prep.EnvOverlay, ep, g.RuntimeSecrets(), mountedEnv)
	g.attachToolRelayEnv(sessionID, envOverlay)
	if coordCfg.Token != "" {
		envOverlay["SOLIR_COORDINATOR_TOKEN"] = coordCfg.Token
	}
	envUnset := g.applyMaasRunBinding(layout.Root, toolID, sendReq.GetModel(), envOverlay, &args)

	workDir := g.resolveRunWorkDir(sessionID, sendReq.GetProjectId())
	if authMsg, ok := g.ensureToolSandboxReady(ctx, sessionID, profileID, toolID, binPath, workDir, envOverlay, layout, snap); !ok {
		return parsedCLIOutput{Text: authMsg}, fmt.Errorf("%s sandbox authentication required", toolID)
	}
	baseGrants := append(append([]sandbox.PathGrant(nil), snap.PathGrants...), mountedGrants...)
	execGrants := g.grantsWithExplicitBinaryDir(
		appendAttachmentReadGrants(baseGrants, attachments, layout.Root, g.cfg.UserHome),
		binPath,
		layout.Root,
	)
	if coordCfg.IsMainChat {
		execGrants = clampGrantsReadOnly(execGrants)
	}
	prepared, err := g.cfg.Driver.Prepare(ctx, sandbox.ExecSpec{
		SessionID:         sessionID,
		ProfileID:         profileID,
		WorkDir:           workDir,
		ReadOnlyWorkDir:   coordCfg.IsMainChat,
		Binary:            binPath,
		Args:              args,
		Env:               envOverlay,
		EnvUnset:          envUnset,
		Layout:            layout,
		UserHome:          g.cfg.UserHome,
		Grants:            execGrants,
		ProxyURL:          g.ProxyURL(),
		ComputerUseSocket: ep.SocketPath,
		ComputerUseBinary: ep.BinaryPath,
		CoordinatorSocket: coordCfg.SocketPath,
		CoordinatorBinary: coordCfg.BinaryPath,
	})
	if err != nil {
		return parsedCLIOutput{}, err
	}
	defer prepared.Cleanup()
	out, runErr := prepared.Cmd.CombinedOutput()
	if runErr != nil {
		return formatSandboxedToolError(toolID, sendReq.GetModel(), layout.ProfileHome(profileID), out, runErr), runErr
	}
	return parseCLIOutputAndUsage(toolID, sendReq.GetModel(), string(out)), nil
}

func (g *Gateway) checkMaasCredentialReady(toolID string) (string, bool) {
	cli := strings.ToLower(strings.TrimSpace(toolID))
	if cli == "" {
		return "", true
	}
	g.stateMu.RLock()
	cfg, ok := g.maasRouting[cli]
	var provName, provID, baseURL string
	var enabled bool
	if ok && strings.EqualFold(strings.TrimSpace(cfg.Mode), "maas") {
		if prov := g.maasProviders[cfg.ProviderID]; prov != nil {
			enabled = prov.Enabled
			provID = prov.ID
			provName = prov.Name
			baseURL = prov.BaseURL
		}
	}
	g.stateMu.RUnlock()

	if !enabled || provID == "" {
		return "", true
	}
	if g.resolveMaasAPIKey(provID) != "" {
		return "", true
	}
	label := fallbackStr(provName, provID)
	msg := fmt.Sprintf(
		"API key for Model Provider %q (%s) is missing from OS Keychain, so %s cannot run in MaaS mode. Open Settings -> Models, edit %q, and save its API key again.",
		label,
		baseURL,
		cli,
		label,
	)
	return msg, false
}

func (g *Gateway) ensureToolSandboxReady(
	ctx context.Context,
	sessionID, profileID, toolID, binPath, workDir string,
	envOverlay map[string]string,
	layout *sandbox.SandboxLayout,
	snap sandbox.PersistedPolicy,
) (string, bool) {
	if msg, ok := g.checkMaasCredentialReady(toolID); !ok {
		return msg, false
	}
	if !strings.EqualFold(toolID, "agy") {
		return "", true
	}
	return g.checkAgySandboxAuth(ctx, sessionID, profileID, binPath, workDir, envOverlay, layout, snap)
}

func formatSandboxedToolError(toolID, model, profileHome string, out []byte, runErr error) parsedCLIOutput {
	if len(out) == 0 {
		return parsedCLIOutput{Text: runErr.Error()}
	}
	outStr := strings.TrimSpace(string(out))
	parsed := parseCLIOutputAndUsage(toolID, model, outStr)
	text := strings.TrimSpace(parsed.Text)
	if text == "" {
		text = outStr
	}
	if strings.EqualFold(toolID, "agy") && isAgyAuthFailure(outStr, text) {
		invalidateAgyAuthMarker(profileHome)
	}
	if strings.EqualFold(toolID, "claude") && isClaudeAuthFailure(outStr, text) {
		return parsedCLIOutput{
			Text:  formatClaudeSandboxAuthHint(profileHome),
			Usage: parsed.Usage,
		}
	}
	return parsedCLIOutput{Text: text, Usage: parsed.Usage}
}

func isAgyAuthFailure(rawOut, parsedText string) bool {
	return strings.Contains(rawOut, "Authentication required") ||
		strings.Contains(rawOut, "not logged into Antigravity") ||
		strings.Contains(parsedText, "Authentication required") ||
		strings.Contains(parsedText, "not logged into Antigravity")
}

func isClaudeAuthFailure(rawOut, parsedText string) bool {
	combined := strings.ToLower(rawOut + "\n" + parsedText)
	return strings.Contains(combined, "no_credential") ||
		strings.Contains(combined, "not logged in") ||
		strings.Contains(combined, "please run /login")
}

func formatClaudeSandboxAuthHint(profileHome string) string {
	return fmt.Sprintf(
		"Claude Code is not signed in inside the Solir sandbox yet. Open Settings -> Safety & Isolation to import host Claude auth, configure a Model Provider in Settings -> Models, or run:\nHOME=%q claude auth login",
		profileHome,
	)
}

func appendAttachmentReadGrants(base []sandbox.PathGrant, attachments []string, layoutRoot, userHome string) []sandbox.PathGrant {
	grants := append([]sandbox.PathGrant(nil), base...)
	if len(attachments) == 0 {
		return grants
	}
	cleanRoot := filepath.Clean(layoutRoot)
	seen := make(map[string]bool, len(attachments))
	for _, raw := range attachments {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		dir := filepath.Clean(filepath.Dir(p))
		if dir == "" || dir == "." || seen[dir] {
			continue
		}
		seen[dir] = true
		if cleanRoot != "" && cleanRoot != "." && (dir == cleanRoot || strings.HasPrefix(dir, cleanRoot+string(filepath.Separator))) {
			continue
		}
		if err := sandbox.ValidateGrantPath(dir, userHome); err != nil {
			continue
		}
		grants = append(grants, sandbox.PathGrant{
			Path:   dir,
			Access: sandbox.AccessReadOnly,
			Scope:  sandbox.ScopeOnce,
		})
	}
	return grants
}

func (g *Gateway) checkAgySandboxAuth(
	ctx context.Context,
	sessionID, profileID, binPath, workDir string,
	envOverlay map[string]string,
	layout *sandbox.SandboxLayout,
	snap sandbox.PersistedPolicy,
) (string, bool) {
	if strings.TrimSpace(envOverlay["GEMINI_API_KEY"]) != "" {
		return "", true
	}
	activeProfile := fallbackStr(profileID, snap.ActiveProfileID)
	profileHome := layout.ProfileHome(activeProfile)
	markerPath := agyAuthMarkerPath(profileHome)
	if _, err := os.Stat(markerPath); err == nil {
		return "", true
	}
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	prepared, err := g.cfg.Driver.Prepare(checkCtx, sandbox.ExecSpec{
		SessionID: sessionID,
		ProfileID: activeProfile,
		WorkDir:   workDir,
		Binary:    binPath,
		Args:      []string{"login", "--status"},
		Env:       envOverlay,
		Layout:    layout,
		UserHome:  g.cfg.UserHome,
		Grants:    snap.PathGrants,
		ProxyURL:  g.ProxyURL(),
	})
	if err != nil {
		return "", true
	}
	defer prepared.Cleanup()
	out, err := prepared.Cmd.CombinedOutput()
	if err == nil {
		writeAgyAuthMarker(markerPath)
		return "", true
	}
	if strings.Contains(strings.ToLower(string(out)), "not signed in") {
		msg := fmt.Sprintf("Antigravity CLI (agy) is not signed in inside the Solir sandbox.\nRun the command below in a terminal, then retry:\nHOME=%q agy login", profileHome)
		return msg, false
	}
	return "", true
}

func agyAuthMarkerPath(profileHome string) string {
	return filepath.Join(profileHome, ".gemini", "antigravity-cli", ".solir-auth-ok")
}

func writeAgyAuthMarker(markerPath string) {
	if err := os.MkdirAll(filepath.Dir(markerPath), 0o700); err != nil {
		slog.Debug("create agy auth marker dir failed", "err", err)
		return
	}
	if err := os.WriteFile(markerPath, []byte("ok\n"), 0o600); err != nil {
		slog.Debug("write agy auth marker failed", "err", err)
	}
}

func invalidateAgyAuthMarker(profileHome string) {
	markerPath := agyAuthMarkerPath(profileHome)
	if err := os.Remove(markerPath); err != nil && !os.IsNotExist(err) {
		slog.Debug("remove agy auth marker failed", "err", err)
	}
}

func (g *Gateway) resolveRunWorkDir(sessionID, reqProjectID string) string {
	sess := g.sessionSnapshot(sessionID)
	if sess != nil && strings.TrimSpace(sess.GetWorktreePath()) != "" {
		return sess.GetWorktreePath()
	}
	pid := strings.TrimSpace(reqProjectID)
	if pid == "" && sess != nil {
		pid = strings.TrimSpace(sess.GetProjectId())
	}
	if pid != "" {
		return g.ProjectDir(pid)
	}
	return ""
}

func (g *Gateway) resolveValidatedAttachments(sessionID string, raw []string, layout *sandbox.SandboxLayout) ([]string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	_, _, artifactsDir, err := layout.EnsureSessionDirs(sessionID)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(raw))
	for _, entry := range raw {
		trimmed := strings.TrimSpace(entry)
		if trimmed == "" {
			continue
		}
		resolved, rErr := g.resolveSingleAttachment(trimmed, artifactsDir)
		if rErr != nil {
			return nil, rErr
		}
		out = append(out, resolved)
	}
	return out, nil
}

func (g *Gateway) resolveSingleAttachment(ref, artifactsDir string) (string, error) {
	if strings.HasPrefix(ref, "solir://attachments/") {
		if g.cfg.Sessions == nil {
			return "", errors.New("sessionlog unavailable for attachment resolution")
		}
		_, digest, srcPath, err := g.cfg.Sessions.ResolveAttachmentURI(ref)
		if err != nil {
			return "", err
		}
		dstPath := filepath.Join(artifactsDir, digest)
		if err := copyAttachmentFile(srcPath, dstPath); err != nil {
			return "", err
		}
		return dstPath, nil
	}
	if g.cfg.Policy == nil || !g.cfg.Policy.IsPathWithinAllowedScope(ref) {
		return "", fmt.Errorf("attachment path %q is outside allowed sandbox scope", ref)
	}
	return filepath.Clean(ref), nil
}

func copyAttachmentFile(src, dst string) error {
	if _, err := os.Stat(dst); err == nil {
		return nil
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func (g *Gateway) resolveMountedRunContextWithGrants(
	rawSkills, rawMCPs []string,
	baseMCPs map[string]any,
) (string, map[string]any, map[string]string, []sandbox.PathGrant) {
	skills := dedupeNonEmptyStrings(rawSkills)
	mcps := dedupeNonEmptyStrings(rawMCPs)
	envAdd := make(map[string]string, 2)
	var mcpMap map[string]any
	if len(baseMCPs) > 0 {
		mcpMap = make(map[string]any, len(baseMCPs)+len(mcps))
		maps.Copy(mcpMap, baseMCPs)
	}
	var promptParts []string
	var grants []sandbox.PathGrant
	if len(skills) > 0 {
		envAdd["SOLIR_MOUNTED_SKILLS"] = strings.Join(skills, ",")
		part, skillGrants := g.buildMountedSkillsPromptAndGrants(skills)
		promptParts = append(promptParts, part)
		grants = append(grants, skillGrants...)
	}
	if len(mcps) > 0 {
		envAdd["SOLIR_MOUNTED_MCPS"] = strings.Join(mcps, ",")
		var mcpGrants []sandbox.PathGrant
		mcpMap, mcpGrants = g.mergeExplicitMountedMCPConfigs(mcps, mcpMap)
		grants = append(grants, mcpGrants...)
	}
	return strings.Join(promptParts, "\n"), mcpMap, envAdd, grants
}

func (g *Gateway) resolveMountedRunContext(
	rawSkills, rawMCPs []string,
	baseMCPs map[string]any,
) (string, map[string]any, map[string]string) {
	prompt, mcps, envAdd, _ := g.resolveMountedRunContextWithGrants(rawSkills, rawMCPs, baseMCPs)
	return prompt, mcps, envAdd
}

func (g *Gateway) buildMountedSkillsPromptAndGrants(skills []string) (string, []sandbox.PathGrant) {
	var sb strings.Builder
	sb.WriteString("Active mounted skills: " + strings.Join(skills, ", "))
	hasBuiltinA2UI := false
	for _, name := range skills {
		if strings.EqualFold(strings.TrimSpace(name), A2UIBuiltinSkillName) {
			hasBuiltinA2UI = true
			break
		}
	}
	var grants []sandbox.PathGrant
	if g.cfg.UserHome != "" {
		mounts := localenv.ResolveExplicitSkills(g.cfg.UserHome, skills)
		for _, m := range mounts {
			appendMountedSkillSection(&sb, m)
			if err := sandbox.ValidateGrantPath(m.DirPath, g.cfg.UserHome); err == nil {
				grants = append(grants, sandbox.PathGrant{
					Path:   m.DirPath,
					Access: sandbox.AccessReadOnly,
					Scope:  sandbox.ScopeOnce,
				})
			}
		}
	}
	if hasBuiltinA2UI {
		sb.WriteString("\n\n" + builtInA2UISkillPrompt())
	}
	return sb.String(), grants
}

func appendMountedSkillSection(sb *strings.Builder, m localenv.ExplicitSkillMount) {
	if m.Description != "" {
		sb.WriteString("\n- " + m.Name + ": " + m.Description)
	}
	if m.Body != "" {
		sb.WriteString("\n\n[Mounted Skill: " + m.Name + " (" + filepath.Join(m.DirPath, "SKILL.md") + ")]\n" + m.Body)
	}
}

func appendBuiltinA2UISkillPrompt(existing string) string {
	const marker = "Solir A2UI v1.0 Interactive Surface Output:"
	if strings.Contains(existing, marker) {
		return existing
	}
	if strings.TrimSpace(existing) == "" {
		return builtInA2UISkillPrompt()
	}
	return existing + "\n\n" + builtInA2UISkillPrompt()
}

func prependNonClaudePromptContext(toolID, prompt, coordPrompt, skillPrompt string) string {
	if strings.EqualFold(toolID, "claude") {
		return prompt
	}
	parts := make([]string, 0, 3)
	if strings.TrimSpace(coordPrompt) != "" {
		parts = append(parts, coordPrompt)
	}
	if strings.TrimSpace(skillPrompt) != "" {
		parts = append(parts, skillPrompt)
	}
	parts = append(parts, prompt)
	return strings.Join(parts, "\n\n")
}

func truncateHistoryEntry(raw string, maxRunes int) string {
	trimmed := strings.TrimSpace(raw)
	runes := []rune(trimmed)
	if len(runes) <= maxRunes {
		return trimmed
	}
	return string(runes[:maxRunes]) + "..."
}

func formatSessionHistoryEntry(ev sessionlog.EventEnvelope, currentBlockID, fallbackTool string) (string, bool) {
	if ev.BlockID == currentBlockID || ev.BlockKind != sessionlog.BlockText {
		return "", false
	}
	blk, ok := envelopeToStreamBlock(ev, fallbackTool)
	if !ok {
		return "", false
	}
	roleLabel := ""
	switch blk.GetRole() {
	case clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER:
		roleLabel = "User"
	case clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT:
		roleLabel = "Assistant"
	default:
		return "", false
	}
	content := truncateHistoryEntry(blk.GetContent(), maxSessionHistoryEntryChars)
	if content == "" {
		return "", false
	}
	return fmt.Sprintf("%s:\n%s", roleLabel, content), true
}

func trimHistoryEntriesToBudget(entries []string) []string {
	if len(entries) > maxSessionHistoryMessages {
		entries = entries[len(entries)-maxSessionHistoryMessages:]
	}
	total := 0
	start := len(entries)
	for i, entrie := range slices.Backward(entries) {
		nextTotal := total + len(entrie)
		if total > 0 && nextTotal > maxSessionHistoryTotalChars {
			break
		}
		total = nextTotal
		start = i
	}
	return entries[start:]
}

func sliceEventsFromLatestCompaction(events []sessionlog.EventEnvelope) []sessionlog.EventEnvelope {
	lastIdx := -1
	for i, ev := range events {
		if ev.Type == "session.compacted" {
			lastIdx = i
		}
	}
	if lastIdx >= 0 {
		return events[lastIdx:]
	}
	return events
}

func (g *Gateway) buildRecentSessionHistoryContext(sessionID, currentRunID string) string {
	sid := strings.TrimSpace(sessionID)
	if sid == "" || g.cfg.Sessions == nil {
		return ""
	}
	events, err := g.cfg.Sessions.Replay(sid, 0)
	if err != nil || len(events) == 0 {
		return ""
	}
	events = sliceEventsFromLatestCompaction(events)
	currentBlockID := "blk-u-" + currentRunID
	fallbackTool := g.sessionToolFallback(sid)
	entries := make([]string, 0, len(events))
	for _, ev := range events {
		if ev.Type == "session.compacted" {
			if formatted, ok := formatCompactionHistoryEntry(ev); ok {
				entries = append(entries, formatted)
			}
			continue
		}
		if formatted, ok := formatSessionHistoryEntry(ev, currentBlockID, fallbackTool); ok {
			entries = append(entries, formatted)
		}
	}
	if len(entries) == 0 {
		return ""
	}
	kept := trimHistoryEntriesToBudget(entries)
	if len(kept) == 0 {
		return ""
	}
	return "[Recent Conversation History in This Session]\n" + strings.Join(kept, "\n\n")
}

func formatCompactionHistoryEntry(ev sessionlog.EventEnvelope) (string, bool) {
	var payload map[string]any
	if err := json.Unmarshal(ev.Payload, &payload); err != nil {
		return "", false
	}
	raw, _ := payload["content"].(string)
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}
	return "System:\n" + truncateHistoryEntry(trimmed, maxSessionHistoryEntryChars), true
}

func (g *Gateway) mergeExplicitMountedMCPConfigs(
	mcps []string,
	dst map[string]any,
) (map[string]any, []sandbox.PathGrant) {
	if g.cfg.UserHome == "" {
		return dst, nil
	}
	resolved := localenv.ResolveExplicitMCPServers(g.cfg.UserHome, mcps)
	var grants []sandbox.PathGrant
	for _, m := range resolved {
		if dst == nil {
			dst = make(map[string]any, len(resolved))
		}
		if _, exists := dst[m.Name]; exists {
			continue
		}
		entry := map[string]any{}
		if m.Command != "" {
			entry["command"] = m.Command
			entry["args"] = m.Args
			if dirGrant, ok := g.validatedMCPBinaryDirGrant(m.Command); ok {
				grants = append(grants, dirGrant)
			}
		}
		if m.URL != "" {
			entry["url"] = m.URL
		}
		dst[m.Name] = entry
	}
	return dst, grants
}

func (g *Gateway) validatedMCPBinaryDirGrant(cmdPath string) (sandbox.PathGrant, bool) {
	cleanCmd := strings.TrimSpace(cmdPath)
	if cleanCmd == "" || !filepath.IsAbs(cleanCmd) {
		return sandbox.PathGrant{}, false
	}
	dir := filepath.Clean(filepath.Dir(cleanCmd))
	if dir == "" || dir == "." || dir == "/" {
		return sandbox.PathGrant{}, false
	}
	if err := sandbox.ValidateGrantPath(dir, g.cfg.UserHome); err != nil {
		return sandbox.PathGrant{}, false
	}
	return sandbox.PathGrant{
		Path:   dir,
		Access: sandbox.AccessReadOnly,
		Scope:  sandbox.ScopeOnce,
	}, true
}

func dedupeNonEmptyStrings(items []string) []string {
	var out []string
	for _, item := range items {
		t := strings.TrimSpace(item)
		if t == "" || slices.Contains(out, t) {
			continue
		}
		out = append(out, t)
	}
	return out
}

func (g *Gateway) prepareComputerUseForRun() (computeruse.Endpoint, map[string]any) {
	ep, ok := g.activeComputerUseEndpoint()
	if !ok || g.cfg.ComputerUse == nil {
		return computeruse.Endpoint{}, nil
	}
	cuaCfg, ok := g.cfg.ComputerUse.MCPServerConfig()
	if !ok {
		return computeruse.Endpoint{}, nil
	}
	return ep, map[string]any{"cua-driver": cuaCfg}
}

func isNonEnvSecretKey(k string) bool {
	return strings.HasPrefix(k, MaasSecretKeyPrefix) ||
		strings.HasPrefix(k, RelaySecretKeyPrefix) ||
		strings.HasPrefix(k, RelayTargetURLKeyPrefix) ||
		strings.HasPrefix(k, connector.SecretKeyPrefix)
}

func buildToolEnvOverlay(
	prepEnv map[string]string,
	ep computeruse.Endpoint,
	secrets map[string]string,
	mountedEnv map[string]string,
) map[string]string {
	envOverlay := make(map[string]string, len(prepEnv)+len(secrets)+len(mountedEnv)+4)
	maps.Copy(envOverlay, prepEnv)
	if ep.Active {
		envOverlay["CUA_DRIVER_EMBEDDED"] = "1"
		if ep.HostBundleID != "" {
			envOverlay["CUA_DRIVER_HOST_BUNDLE_ID"] = ep.HostBundleID
		}
	}
	for k, v := range secrets {
		if isNonEnvSecretKey(k) {
			continue
		}
		envOverlay[k] = v
	}
	maps.Copy(envOverlay, mountedEnv)
	return envOverlay
}

func (g *Gateway) revokeSessionRelayGrants(sid string) {
	if g.relay == nil || strings.TrimSpace(sid) == "" {
		return
	}
	revoked := g.relay.RevokeSession(sid)
	if revoked > 0 {
		slog.Info("revoked session tool relay grants", "sessionId", sid, "count", revoked)
		g.refreshScrubberSecrets()
	}
}

func parseRelayConfiguredSecret(key string, secrets map[string]string) (alias, targetURL, headerName string, ok bool) {
	if !strings.HasPrefix(key, RelaySecretKeyPrefix) {
		return "", "", "", false
	}
	raw := strings.TrimSpace(strings.TrimPrefix(key, RelaySecretKeyPrefix))
	if raw == "" {
		return "", "", "", false
	}
	parts := strings.Split(raw, "|")
	alias = strings.TrimSpace(parts[0])
	if alias == "" {
		return "", "", "", false
	}
	if len(parts) >= 2 {
		targetURL = strings.TrimSpace(parts[1])
	}
	if len(parts) >= 3 {
		headerName = strings.TrimSpace(parts[2])
	}
	if targetURL == "" {
		targetURL = strings.TrimSpace(secrets[RelayTargetURLKeyPrefix+alias])
	}
	if targetURL == "" {
		return "", "", "", false
	}
	return alias, targetURL, headerName, true
}

func sanitizeRelayEnvAlias(alias string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(strings.TrimSpace(alias)) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	return strings.Trim(b.String(), "_")
}

func (g *Gateway) attachToolRelayEnv(sessionID string, envOverlay map[string]string) {
	if g.relay == nil || envOverlay == nil || strings.TrimSpace(sessionID) == "" {
		return
	}
	secrets := g.RuntimeSecrets()
	keys := make([]string, 0, len(secrets))
	for k := range secrets {
		keys = append(keys, k)
	}
	slices.Sort(keys)

	issued := false
	for _, k := range keys {
		alias, targetURL, headerName, ok := parseRelayConfiguredSecret(k, secrets)
		if !ok {
			continue
		}
		lease, err := g.relay.IssueGrant(sandbox.RelayGrantSpec{
			SessionID:         sessionID,
			TargetBaseURL:     targetURL,
			SecretHeaderName:  headerName,
			SecretValuePrefix: "Bearer ",
			SecretKeyRef:      k,
		})
		if err != nil {
			slog.Debug("tool relay grant skipped", "sessionId", sessionID, "secretRef", k, "err", err)
			continue
		}
		if envAlias := sanitizeRelayEnvAlias(alias); envAlias != "" {
			envOverlay["SOLIR_TOOL_RELAY_GRANT_"+envAlias] = lease.GrantID
			envOverlay["SOLIR_TOOL_RELAY_LEASE_"+envAlias] = lease.LeaseSecret
		}
		issued = true
	}
	if issued {
		g.refreshScrubberSecrets()
	}
	if issued || g.relay.HasSessionGrants(sessionID) {
		envOverlay["SOLIR_TOOL_RELAY_URL"] = g.relay.Endpoint()
	}
}

func appendAttachmentsToPrompt(prompt string, attachments []string) string {
	if len(attachments) == 0 {
		return prompt
	}
	return prompt + "\n\nAttached files:\n- " + strings.Join(attachments, "\n- ")
}

func (g *Gateway) applyMaasRunBinding(
	sandboxRoot, toolID, selectedModel string,
	env map[string]string,
	args *[]string,
) []string {
	spec := g.buildMaasBindingSpec(sandboxRoot, strings.ToLower(toolID), selectedModel)
	binding, err := isolation.PrepareCLIMaaSBinding(spec)
	if err != nil || binding == nil {
		return nil
	}
	for _, k := range binding.EnvUnset {
		delete(env, k)
	}
	maps.Copy(env, binding.EnvOverlay)
	*args = append(append([]string(nil), binding.CLIArgs...), *args...)
	return binding.EnvUnset
}

func (g *Gateway) buildMaasBindingSpec(sandboxRoot, cliID, selectedModel string) isolation.MaaSBindingSpec {
	g.stateMu.RLock()
	cfg, ok := g.maasRouting[cliID]
	var prov *maas.MaasProvider
	if ok && cfg.Mode == "maas" {
		prov = g.maasProviders[cfg.ProviderID]
	}
	g.stateMu.RUnlock()

	if prov == nil || !prov.Enabled {
		return isolation.MaaSBindingSpec{CLI: cliID, Mode: "native"}
	}
	modelID := fallbackStr(selectedModel, cfg.DefaultModel)
	models := make([]isolation.MaaSModelSpec, 0, len(prov.Models))
	for _, m := range prov.Models {
		models = append(models, isolation.MaaSModelSpec{
			ID: m.ID, ContextWindow: m.ContextWindow, MaxOutputTokens: m.MaxOutputTokens,
			Reasoning: m.Reasoning, Vision: m.Vision,
		})
	}
	return isolation.MaaSBindingSpec{
		SandboxRoot: sandboxRoot, CLI: cliID, Mode: "maas",
		ProviderID: prov.ID, ProviderName: prov.Name,
		RootURL: prov.RootURL, V1URL: prov.V1URL, APIKey: g.resolveMaasAPIKey(prov.ID),
		SelectedModel: modelID, Models: models,
	}
}

func (g *Gateway) grantsWithExplicitBinaryDir(base []sandbox.PathGrant, binPath, sandboxRoot string) []sandbox.PathGrant {
	out := append([]sandbox.PathGrant(nil), base...)
	binDir := filepath.Clean(filepath.Dir(strings.TrimSpace(binPath)))
	if binDir == "" || binDir == "." || binDir == "/" {
		return out
	}
	if strings.HasPrefix(binDir, filepath.Clean(sandboxRoot)) {
		return out
	}
	if err := sandbox.ValidateGrantPath(binDir, g.cfg.UserHome); err != nil {
		return out
	}
	return append(out, sandbox.PathGrant{
		Path:   binDir,
		Access: sandbox.AccessReadOnly,
		Scope:  sandbox.ScopeOnce,
	})
}

func clampGrantsReadOnly(base []sandbox.PathGrant) []sandbox.PathGrant {
	if len(base) == 0 {
		return nil
	}
	out := make([]sandbox.PathGrant, len(base))
	for i, g := range base {
		if g.Access == sandbox.AccessReadWrite {
			g.Access = sandbox.AccessReadOnly
		}
		out[i] = g
	}
	return out
}

func (g *Gateway) resolveToolBinary(toolID string) string {
	if g.cfg.Tools == nil {
		return tools.ExplicitEnvToolPath(toolID, g.cfg.UserHome)
	}
	for _, entry := range g.cfg.Tools.List().Tools {
		if entry.ID == toolID && entry.Installed {
			return entry.BinaryPath
		}
	}
	return ""
}

func (g *Gateway) syncSessionRuntimeSelection(sid, toolID, model, effort string) {
	trimmedSID := strings.TrimSpace(sid)
	if trimmedSID == "" {
		return
	}
	trimmedTool := strings.TrimSpace(toolID)
	trimmedModel := strings.TrimSpace(model)
	trimmedEffort := strings.TrimSpace(effort)

	var updated *clefpb.Session
	g.stateMu.Lock()
	if sess := g.sessionsMeta[trimmedSID]; sess != nil {
		nextTool := sess.GetToolId()
		if trimmedTool != "" {
			nextTool = trimmedTool
		}
		if nextTool != sess.GetToolId() || trimmedModel != sess.GetModel() || trimmedEffort != sess.GetEffort() {
			updated = proto.Clone(sess).(*clefpb.Session)
			updated.ToolId = nextTool
			updated.Model = trimmedModel
			updated.Effort = trimmedEffort
			updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			g.sessionsMeta[trimmedSID] = updated
		}
	}
	g.stateMu.Unlock()
	if updated == nil {
		return
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, trimmedSID, updated)
}

func buildCodexPromptArgs(prompt, model, effort string) []string {
	args := []string{"exec", "--skip-git-repo-check", "--json"}
	if model != "" {
		args = append(args, "--model", model)
	}
	if effort != "" {
		args = append(args, "-c", fmt.Sprintf("model_reasoning_effort=%q", effort))
	}
	return append(args, prompt)
}

func appendModelAndPrompt(args []string, model, prompt string) []string {
	if model != "" {
		args = append(args, "--model", model)
	}
	return append(args, "-p", prompt)
}

func buildAgyPromptArgs(prompt, model, effort string, attachments []string) []string {
	args := []string{"--output-format", "json"}
	wireModel, wireEffort := tools.ResolveAgyModelVariant(model, effort)
	if wireModel != "" {
		args = append(args, "--model", wireModel)
	}
	if wireEffort != "" {
		args = append(args, "--effort", wireEffort)
	}
	args = appendAgyAttachmentDirs(args, attachments)
	return append(args, "-p", prompt)
}

func buildToolPromptArgs(toolID, prompt, model, effort string, attachments []string) []string {
	switch strings.ToLower(strings.TrimSpace(toolID)) {
	case "codex":
		return buildCodexPromptArgs(prompt, model, effort)
	case "claude":
		args := []string{"--output-format", "json"}
		if effort != "" {
			args = append(args, "--effort", effort)
		}
		return appendModelAndPrompt(args, model, prompt)
	case "agy":
		return buildAgyPromptArgs(prompt, model, effort, attachments)
	case "gemini", "qwen":
		return appendModelAndPrompt([]string{"--output-format", "json"}, model, prompt)
	default:
		return appendModelAndPrompt(nil, model, prompt)
	}
}

func appendAgyAttachmentDirs(args, attachments []string) []string {
	if len(attachments) == 0 {
		return args
	}
	seen := make(map[string]bool, len(attachments))
	for _, raw := range attachments {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		dir := filepath.Clean(filepath.Dir(p))
		if dir == "" || dir == "." || seen[dir] {
			continue
		}
		seen[dir] = true
		args = append(args, "--add-dir", dir)
	}
	return args
}

func (g *Gateway) effectivePermissionMode(sessionID string) clefpb.PermissionMode {
	if sess := g.sessionSnapshot(sessionID); sess != nil {
		if mode := sess.GetPermissionMode(); mode != clefpb.PermissionMode_PERMISSION_MODE_UNSPECIFIED {
			return mode
		}
	}
	return g.currentPermissionMode()
}

func (g *Gateway) needsTurnApproval(sessionID string) bool {
	return g.effectivePermissionMode(sessionID) == clefpb.PermissionMode_PERMISSION_MODE_STRICT
}

func (g *Gateway) currentPermissionMode() clefpb.PermissionMode {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	return g.permissionMode
}

func fallbackStr(v, def string) string {
	if strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return def
}
