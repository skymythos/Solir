package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/localenv"
	"github.com/SkyMythos-ai/skybot/internal/maas"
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
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_PREPARE_HANDOFF] = g.opPrepareHandoff
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_RECEIPT] = g.opSessionReceipt
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP] = g.opBootstrap
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_CREATE] = g.opSessionCreate
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_DELETE] = g.opSessionDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_PURGE_ARCHIVED] = g.opSessionPurgeArchived
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_SEND] = g.opSessionSend
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_NOTES] = g.opSessionNotes
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_SELECT_RESPONSE] = g.opSelectResponse
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_REVISE] = g.opSessionRevise
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_STOP] = g.opSessionStop
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_COMPACT] = g.opSessionCompact
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_PROCESSES] = g.opSessionProcesses
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_GOAL] = g.opSessionGoal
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
	mode, locale, prefSeq, sessions, approvals := g.snapshotBootstrapMeta()
	profiles := g.listProfilesSortedPB()
	automations := g.listAutomationsSortedPB()
	sbPB, skillsPB, mcpsPB := g.buildBootstrapSandboxAndDiscovery()
	rawTools, toolEntries := g.snapshotBootstrapTools()
	daemonPub, epoch, topicSeqs := g.snapshotBootstrapRuntime()

	return &clefpb.BootstrapResponse{
		DaemonEpoch:        epoch,
		DaemonPublicKeyHex: daemonPub,
		PermissionMode:     mode,
		GuardianPolicy:     g.guardianSnapshot(),
		Locale:             &clefpb.LocaleSettings{Locale: locale, PrefSeq: prefSeq},
		Sandbox:            sbPB,
		P2P: &clefpb.P2PStatus{
			Product: "Solir", Architecture: "Stave x Clef", Transport: "unix-socket / iroh-pqc",
			Mode: "local-first", PqcHandshake: "X25519+ML-KEM-1024", PqcUpdater: "TUF+Ed25519+ML-DSA-87",
		},
		Projects:    g.listProjectsPB(),
		Sessions:    sessions,
		Profiles:    profiles,
		Automations: automations,
		Tools:       toolEntries,
		Approvals:   approvals,
		Clis:        g.buildBootstrapCLIs(rawTools),
		Skills:      skillsPB,
		McpServers:  mcpsPB,
		Maas:        g.maasStatePB(),
		TopicSeqs:   topicSeqs,
		Connector:   g.connectorSnapshotPB(),
	}, nil
}

func (g *Gateway) sessionSnapshot(sessionID string) *clefpb.Session {
	if sessionID == "" {
		return nil
	}
	g.stateMu.RLock()
	sess := proto.CloneOf(g.sessionsMeta[sessionID])
	g.stateMu.RUnlock()
	g.refreshSessionCounters(sess)
	return sess
}

func (g *Gateway) refreshSessionCounters(sess *clefpb.Session) {
	if sess == nil || g.cfg.Sessions == nil {
		return
	}
	sess.LatestRun = g.runSnapshot(sess.GetId())
	sess.CompactReady = !sess.Archived && g.adapters.CanCompact(sess.ToolId, sess.Id) && g.localThread(sess)
	sum, ok := g.cfg.Sessions.Summary(sess.GetId())
	if !ok {
		return
	}
	sess.Revision = sum.Revision()
	sess.Epoch = sum.Epoch
	sess.LastSeq = sum.LastSeq
	sess.EventCount = clampInt32(sum.EventCount)
	if stamp := sum.UpdatedAt.UTC().Format(time.RFC3339); stamp > sess.GetUpdatedAt() {
		sess.UpdatedAt = stamp
	}
}

func (g *Gateway) projectMainSessionID(projectID string) string {
	return g.projectSnapshot(projectID).GetMainSessionId()
}

func (g *Gateway) checkActiveProject(id string) error {
	if id == "" {
		return nil
	}
	p := g.projectSnapshot(id)
	if p == nil || p.GetArchived() {
		return fmt.Errorf("active project %q not found", id)
	}
	return nil
}

func (g *Gateway) snapshotBootstrapMeta() (
	mode clefpb.PermissionMode,
	locale string,
	prefSeq int64,
	sessions []*clefpb.Session,
	approvals []*clefpb.ApprovalRecord,
) {
	g.stateMu.RLock()
	mode = g.permissionMode
	locale = g.locale
	prefSeq = g.localePrefSeq
	sessions = snapshotMessages(g.sessionsMeta)
	approvals = snapshotMessages(g.approvals)
	g.stateMu.RUnlock()
	for _, sess := range sessions {
		g.refreshSessionCounters(sess)
	}
	slices.SortStableFunc(sessions, func(a, b *clefpb.Session) int {
		return strings.Compare(b.GetUpdatedAt(), a.GetUpdatedAt())
	})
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

func (g *Gateway) opSessionCreate(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CreateSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.GetUseWorktree() {
		return nil, errors.New("choose a baseline at the first edit")
	}
	if in.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH || g.sshHostForProject(in.GetProjectId()) != "" {
		if err := requireLocalIPCPeer(conn, "SSH sessions require local host"); err != nil {
			return nil, err
		}
		return g.createSSHSession(ctx, &in)
	}
	return g.createLocalThread(ctx, &in, req.GetIdempotencyKey())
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

func (g *Gateway) createSessionInternal(ctx context.Context, in *clefpb.CreateSessionRequest) (*clefpb.Session, error) {
	return g.createSessionWithID(ctx, in, fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano()))
}
func (g *Gateway) createSessionWithID(ctx context.Context, in *clefpb.CreateSessionRequest, id string) (*clefpb.Session, error) {
	projectID := strings.TrimSpace(in.GetProjectId())
	if err := g.checkActiveProject(projectID); err != nil {
		return nil, err
	}
	if g.isRemoteCreateRequest(in, projectID) {
		return g.createRemoteSessionMeta(in)
	}
	title := fallbackStr(in.GetTitle(), "New Session")
	toolID := g.resolveProfileDefaultTool(in.GetAgentProfileId(), in.GetToolId())
	parentID := strings.TrimSpace(in.GetParentSessionId())
	if projectID != "" && parentID == "" && in.GetUseWorktree() {
		parentID = g.projectMainSessionID(projectID)
	}

	mode := "current"
	if in.GetUseWorktree() {
		mode = "new_worktree"
	}
	sess := &clefpb.Session{
		Id:               id,
		Title:            title,
		ProjectId:        projectID,
		AgentProfileId:   in.GetAgentProfileId(),
		SandboxProfileId: fallbackStr(in.GetSandboxProfileId(), g.activeSandboxProfileID()),
		ParentSessionId:  parentID,
		ToolId:           toolID,
		Model:            strings.TrimSpace(in.GetModel()),
		Effort:           strings.TrimSpace(in.GetEffort()),
		PermissionMode:   g.currentPermissionMode(),
		UpdatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	if err := g.registerSession(ctx, sess, mode); err != nil {
		return nil, err
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, id, sess)
	g.dispatchHook(ctx, projectID, id, clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START, toolID, map[string]any{
		"title":        title,
		"toolId":       toolID,
		"worktreeMode": sess.GetWorktreeMode(),
	})
	return sess, nil
}

func (g *Gateway) opSessionDelete(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if !isSingleSafeSegment(sid) {
		return nil, errors.New("invalid session_id")
	}
	g.stateMu.Lock()
	removed := g.sessionsMeta[sid]
	if removed == nil {
		g.stateMu.Unlock()
		return nil, fmt.Errorf("session %q not found", sid)
	}
	if removed.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE && removed.GetProjectId() != "" {
		g.stateMu.Unlock()
		return nil, errors.New("archive the project thread to retain its history")
	}
	delete(g.sessionsMeta, sid)
	g.stateMu.Unlock()
	if removed.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		g.deleteRemoteSession(ctx, removed)
	}
	return g.finishRemoval(ctx, []*clefpb.Session{removed}, nil, "deleted"), nil
}

func (g *Gateway) finishRemoval(ctx context.Context, removed []*clefpb.Session, project *clefpb.Project, reason string) *clefpb.WorkspaceRemoval {
	result := &clefpb.WorkspaceRemoval{DeletedProjectId: project.GetId()}
	if project == nil && len(removed) == 0 {
		return result
	}
	for _, sess := range removed {
		repoDir := project.GetDir()
		if project == nil {
			repoDir = g.ProjectDir(sess.GetProjectId())
		}
		g.releaseSessionResources(ctx, sess, repoDir)
		result.DeletedSessionIds = append(result.DeletedSessionIds, sess.GetId())
	}
	slices.Sort(result.DeletedSessionIds)
	g.removeSessionsStorage(result.DeletedSessionIds)
	if project != nil && g.orch != nil {
		g.orch.DeleteProject(project.GetId())
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_WORKSPACE_ITEMS_REMOVED, "", result)
	for _, sess := range removed {
		g.dispatchHook(ctx, sess.GetProjectId(), sess.GetId(), clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_END, sess.GetToolId(), map[string]any{"reason": reason, "toolId": sess.GetToolId()})
	}
	return result
}

func (g *Gateway) releaseSessionResources(ctx context.Context, sess *clefpb.Session, repoDir string) {
	sid := sess.GetId()
	g.cfg.Loop.StopSession(sid)
	g.revokeSessionRelayGrants(sid)
	if g.adapters != nil {
		g.adapters.DropSession(sid)
	}
	g.runStateMu.Lock()
	delete(g.sessionActivity, sid)
	g.runStateMu.Unlock()
	g.stateMu.Lock()
	delete(g.sessionCheckpoints, sid)
	g.stateMu.Unlock()
	if g.orch != nil {
		g.orch.DeleteSession(sid)
	}
	if sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		g.releaseRemoteSession(ctx, sess)
		return
	}
	g.cleanupSessionWorktree(ctx, sess, repoDir)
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

func (g *Gateway) collectArchivedForPurge(targets map[string]bool) []*clefpb.Session {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	var removed []*clefpb.Session
	for sid, sess := range g.sessionsMeta {
		if !sess.GetArchived() || g.projectsMeta[sess.GetProjectId()].GetMainSessionId() == sid {
			continue
		}
		if targets != nil && !targets[sid] {
			continue
		}
		removed = append(removed, sess)
		delete(g.sessionsMeta, sid)
	}
	return removed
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
		return &clefpb.WorkspaceRemoval{}, nil
	}
	return g.finishRemoval(ctx, g.collectArchivedForPurge(targets), nil, "purged"), nil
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
	if in.GetArchived() && g.turnInProgress(sid) {
		g.stateMu.Unlock()
		return nil, errors.New("stop the active turn before archiving")
	}
	if in.GetArchived() && g.projectsMeta[orig.GetProjectId()].GetMainSessionId() == sid {
		g.stateMu.Unlock()
		return nil, errors.New("archive the project to archive its main session")
	}
	var sess *clefpb.Session
	if ok {
		sess = proto.CloneOf(orig)
		sess.Archived = in.GetArchived()
		if sess.Archived {
			stopGoal(sess, "archived")
		}
		sess.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[sid] = sess
	}
	g.stateMu.Unlock()
	if !ok {
		return nil, fmt.Errorf("session %q not found", sid)
	}
	if in.GetArchived() {
		g.revokeSessionRelayGrants(sid)
		if g.adapters != nil {
			g.adapters.DropSession(sid)
		}
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, sess)
	return sess, nil
}

func (g *Gateway) opSessionStop(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.StopSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.ReconcileInterrupted {
		if err := requireLocalIPCPeer(conn, "interruption reconciliation requires the local host"); err != nil {
			return nil, err
		}
	}
	sid := in.GetSessionId()
	if hostID := g.sshHostForSession(in.GetSessionId()); hostID != "" {
		var out clefpb.TurnEvent
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_STOP, &in, &out); err != nil {
			return nil, err
		}
		return &out, nil
	}
	sess, remote := g.isRemoteSession(sid)
	projID, toolID := sess.GetProjectId(), sess.GetToolId()
	if remote {
		g.stopRemoteSession(ctx, sess)
		g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT, toolID, map[string]any{"source": "remote_stop"})
		return &clefpb.TurnEvent{SessionId: sid}, nil
	}
	return g.stopLocalRun(&in)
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
	sess := g.sessionSnapshot(sid)
	projID, toolID := sess.GetProjectId(), sess.GetToolId()
	if blocked, reason := g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_COMPACT, toolID, map[string]any{"toolId": toolID}); blocked {
		return nil, hookBlockedError(reason)
	}
	if g.adapters != nil {
		if err := g.adapters.CompactThread(ctx, sid); err == nil {
			g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT, toolID, map[string]any{"toolId": toolID, "source": "adapter"})
			return &clefpb.TurnEvent{SessionId: sid, Status: "compacted"}, nil
		}
	}
	g.emitGatewayCompactionNotice(sid)
	g.dispatchHook(ctx, projID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT, toolID, map[string]any{"toolId": toolID, "source": "gateway"})
	return &clefpb.TurnEvent{SessionId: sid, Status: "compacted"}, nil
}

func (g *Gateway) emitGatewayCompactionNotice(sid string) {
	blk := &clefpb.StreamBlock{
		Id:        fmt.Sprintf("blk-compact-%d", time.Now().UTC().UnixNano()),
		SessionId: sid,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE,
		Title:     "Context compacted",
		Content:   "Earlier conversation context was compacted to preserve context window.",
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
		Type:      "item.completed",
		BlockID:   blk.GetId(),
		BlockKind: sessionlog.BlockNotice,
		Payload:   buildStreamBlockLogPayload(blk, ""),
	}); err != nil {
		slog.Debug("append compact notice failed", "sessionId", sid, "err", err)
	}
}

func (g *Gateway) opSessionSearch(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionSearchRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	if g.cfg.Sessions == nil {
		return &clefpb.SessionSearchResponse{}, nil
	}
	if in.SessionId != "" {
		return g.findInSession(ctx, &in)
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
			SessionId: hit.Summary.ID, BlockId: hit.BlockID, EventSeq: hit.EventSeq, Epoch: hit.Summary.Epoch,
			Title:         g.scrubber.ScrubString(title),
			Cli:           cli,
			Snippet:       g.scrubber.ScrubString(hit.Snippet),
			UpdatedAtUnix: hit.Summary.UpdatedAt.UTC().Unix(),
		})
	}
	return &clefpb.SessionSearchResponse{Hits: out}, nil
}

func (g *Gateway) activeSession(rawID string) (*clefpb.Session, error) {
	id := strings.TrimSpace(rawID)
	if !isSingleSafeSegment(id) {
		return nil, errors.New("invalid session_id")
	}
	sess := g.sessionSnapshot(id)
	if sess == nil || sess.GetArchived() {
		return nil, fmt.Errorf("active session %q not found", id)
	}
	if err := g.checkActiveProject(sess.GetProjectId()); err != nil {
		return nil, err
	}
	return sess, nil
}

func (g *Gateway) prepareSessionSend(in *clefpb.SendPromptRequest) (*clefpb.Session, error) {
	in.Prompt = strings.TrimSpace(in.GetPrompt())
	if in.Prompt == "" {
		return nil, errors.New("prompt is required")
	}
	sess, err := g.activeSession(in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if err := g.checkPromptAttachments(sess, in.GetAttachments()); err != nil {
		return nil, err
	}
	in.SessionId = sess.GetId()
	in.AttachmentNames = g.attachmentLabels(in.AttachmentNames, len(in.Attachments))
	in.ToolId = strings.TrimSpace(in.GetToolId())
	if in.ToolId == "" {
		in.ToolId = sess.GetToolId()
		in.Model = fallbackStr(in.GetModel(), sess.GetModel())
		in.Effort = fallbackStr(in.GetEffort(), sess.GetEffort())
	}
	if model := magpieModel(in.ToolId); model != "" {
		in.Model = model
	}
	return sess, nil
}

func (g *Gateway) opSessionSend(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SendPromptRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.ReplaceEventSeq != 0 || in.ReplaceBlockId != "" {
		return nil, errors.New("use the local edit action to revise history")
	}
	if in.GetWorkspaceMode() == "write" || in.GetWorkspaceMode() == "coordinate" || in.GetHandoffConfirmed() {
		if err := requireLocalIPCPeer(conn, "editing and handoff require the local host"); err != nil {
			return nil, err
		}
	}
	if in.GetWorkspaceMode() == "" {
		in.WorkspaceMode = "read"
	}
	if hostID := g.sshHostForSession(in.GetSessionId()); hostID != "" {
		var out clefpb.SendPromptResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &in, &out); err != nil {
			return nil, err
		}
		return &out, nil
	}
	return g.sendSessionPrompt(ctx, conn, &in, req.GetIdempotencyKey())
}

func (g *Gateway) sendSessionPrompt(ctx context.Context, conn *peerConn, in *clefpb.SendPromptRequest, key string) (*clefpb.SendPromptResponse, error) {
	return g.sendRoutedPrompt(ctx, conn, in, key, nil)
}

func (g *Gateway) sendRoutedPrompt(ctx context.Context, conn *peerConn, in *clefpb.SendPromptRequest, key string, route *bridgeindex.IMRoute) (*clefpb.SendPromptResponse, error) {
	sess, err := g.prepareSessionSend(in)
	if err != nil {
		return nil, err
	}
	if sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		if in.GetWorkspaceMode() == "coordinate" {
			return nil, errors.New("dispatch requires a local project")
		}
		if err := g.bindPromptRoute(sess.Id, route); err != nil {
			return nil, err
		}
		return g.sendRemoteSessionPrompt(sess, in.Prompt, key)
	}
	sid := in.SessionId
	if _, loaded := g.admissions.LoadOrStore(sid, struct{}{}); loaded {
		if receipt, err := g.promptLookup(in, key); err != nil || receipt != nil {
			return receipt, err
		}
		return nil, errors.New("another turn is being prepared")
	}
	defer g.admissions.Delete(sid)
	return g.sendLocalPrompt(ctx, conn, in, key, route)
}

func (g *Gateway) sendLocalPrompt(ctx context.Context, conn *peerConn, in *clefpb.SendPromptRequest, key string, route *bridgeindex.IMRoute) (*clefpb.SendPromptResponse, error) {
	sid, prompt, toolID := in.SessionId, in.Prompt, in.ToolId
	sess, err := g.activeSession(sid)
	if err != nil {
		return nil, err
	}
	if previous, err := g.promptLookup(in, key); err != nil || previous != nil {
		return previous, err
	}
	if g.turnInProgress(sid) {
		return nil, errors.New("stop the current execution before sending")
	}
	if err := g.checkRevisionTarget(sess, in); err != nil {
		return nil, err
	}
	if err := g.checkHandoffRevision(ctx, sess, in); err != nil {
		return nil, err
	}
	if err := g.prepareLocalTurn(ctx, sess, in); err != nil {
		return nil, err
	}
	hookProjectID := sess.GetProjectId()
	if err := g.checkBatchConsent(conn, sess, in); err != nil {
		return nil, err
	}
	if blocked, reason := g.dispatchHook(ctx, hookProjectID, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT, toolID, map[string]any{
		"prompt": prompt,
		"toolId": toolID,
		"model":  in.GetModel(),
	}); blocked {
		return nil, hookBlockedError(reason)
	}
	if err := g.bindPromptRoute(sid, route); err != nil {
		return nil, err
	}
	return g.acceptLocalPrompt(ctx, conn, in, key, sess)
}
func (g *Gateway) acceptLocalPrompt(ctx context.Context, conn *peerConn, in *clefpb.SendPromptRequest, key string, sess *clefpb.Session) (*clefpb.SendPromptResponse, error) {
	sid, prompt, toolID, hookProjectID := in.SessionId, in.Prompt, in.ToolId, sess.ProjectId
	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())
	treeSHA, workDir, hasGit := g.captureInitialTurnCheckpoint(ctx, sid, runID)
	scrubbed := g.scrubber.ScrubString(prompt)
	goal := turnGoal(ctx)
	response, duplicate, err := g.recordUserEvent(sessionlog.AppendInput{
		Replace: replacementFor(in), Run: g.acceptedFact(runID, in), SessionID: sid, Title: sess.GetTitle(), ProjectID: hookProjectID, CLI: toolID,
		Type: "chat.prompt", BlockID: "blk-u-" + runID, BlockKind: sessionlog.BlockText,
		IdempotencyKey: key,
		Payload: map[string]any{
			"role": "user", "phase": goal.phase, "content": scrubbed, "turnId": runID, "cli": toolID, "attachments": in.GetAttachments(), "attachmentNames": in.AttachmentNames,
			"checkpointId": runID, "hasGitCheckpoint": hasGit, "verifyScriptSHA256": in.GetVerifyScriptSha256(),
		},
	})
	if err != nil || duplicate {
		return response, err
	}
	g.maybeAutoNameSession(sid, scrubbed)
	g.recordSessionCheckpoint(persistedCheckpoint{
		CheckpointID: runID, SessionID: sid, UserEventSeq: response.GetUserEventSeq(),
		TreeSHA: treeSHA, WorkDir: workDir, Prompt: scrubbed,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	if in.GetWorkspaceMode() == "coordinate" {
		g.asyncMu.Lock()
		delete(g.waveDepthByParent, sid)
		g.asyncMu.Unlock()
	}
	in.Prompt = prompt
	if submitErr := g.submitAcceptedTurn(conn, runID, in, goal); submitErr != nil {
		response.Run = g.runSnapshot(sid)
		slog.Warn("accepted turn could not be scheduled", "runId", runID, "err", submitErr)
	}
	return response, nil
}

func (g *Gateway) recordUserEvent(in sessionlog.AppendInput) (*clefpb.SendPromptResponse, bool, error) {
	if g.cfg.Sessions == nil {
		return nil, false, errors.New("session log unavailable")
	}
	event, duplicate, err := g.cfg.Sessions.Append(in)
	if errors.Is(err, sessionlog.ErrHistoryChanged) {
		return nil, false, historyChanged()
	}
	if err != nil {
		return nil, false, err
	}
	result, err := promptReceipt(event, in.Type)
	if err == nil && !duplicate {
		if in.Replace != nil {
			g.publishReplacement(event)
		}
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, in.SessionID, envelopeToStreamBlock(event, in.CLI))
	}
	return result, duplicate, err
}

func (g *Gateway) recordedReceipt(sid, key, kind string) (*clefpb.SendPromptResponse, error) {
	if key == "" || g.cfg.Sessions == nil {
		return nil, nil
	}
	event, found := g.cfg.Sessions.RecordedEvent(sid, key)
	if !found {
		return nil, nil
	}
	return promptReceipt(event, kind)
}

func promptReceipt(event sessionlog.EventEnvelope, kind string) (*clefpb.SendPromptResponse, error) {
	runID, ok := strings.CutPrefix(event.BlockID, "blk-u-")
	if !ok || event.Type != kind {
		return nil, errors.New("idempotency key already used for another action")
	}
	return &clefpb.SendPromptResponse{RunId: runID, UserEventSeq: event.Seq, Run: factEvent(event.SessionID, event.Run, event.Seq)}, nil
}

func (g *Gateway) submitSessionTurn(conn *peerConn, runID string, in *clefpb.SendPromptRequest) error {
	return g.submitAcceptedTurn(conn, runID, in, goalTurn{})
}

func (g *Gateway) submitAcceptedTurn(conn *peerConn, runID string, in *clefpb.SendPromptRequest, goal goalTurn) error {
	sid := in.GetSessionId()
	runCtx, err := g.reserveRun(g.baseCtx, runID, in)
	if err != nil {
		return err
	}
	started := false
	out := submittedOutcome{id: runID}
	result, err := g.cfg.Loop.Enqueue(runCtx, sid, func(ctx context.Context) error {
		started = true
		start := time.Now()
		if goal.instruction != "" {
			ctx = context.WithValue(ctx, goalTurnKey{}, goal)
		}
		response, execErr := g.executeSubmittedTurn(ctx, conn, runID, in)
		out.usage = response.Usage
		out.text = response.Text
		out.prompt = in.Prompt
		out.elapsed = max(time.Since(start).Milliseconds(), 1)
		return g.finishLocalRun(in, runID, execErr, response.Usage, out.elapsed)
	})
	if err != nil {
		out.err = g.finishLocalRun(in, runID, err, nil, 0)
		g.asyncWG.Go(func() { g.afterSubmittedTurn(conn, sid, out) })
		return out.err
	}
	g.asyncWG.Go(func() {
		out.err = <-result
		if !started {
			out.err = g.finishLocalRun(in, runID, out.err, nil, 0)
		}
		if out.err != nil {
			slog.Debug("session turn ended", "runId", runID, "err", out.err)
		}
		g.afterSubmittedTurn(conn, sid, out)
	})
	return nil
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
	sess, err := g.activeSession(in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		return nil, errors.New("remote sessions do not support local attachments")
	}
	digest, uri, err := g.cfg.Sessions.StoreAttachment(sess.GetId(), in.GetContent())
	if err != nil {
		return nil, err
	}
	return &clefpb.UploadAttachmentResponse{
		Path:      uri,
		Sha256:    digest,
		SizeBytes: uint64(len(in.GetContent())),
	}, nil
}

func sessionPageLimit(requested int32) int {
	if requested <= 0 {
		return defaultLoadBlocksLimit
	}
	return min(int(requested), maxLoadBlocksLimit)
}

func (g *Gateway) opSessionLoadBlocks(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.LoadSessionBlocksRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForSession(in.GetSessionId()); hostID != "" {
		var out clefpb.LoadSessionBlocksResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &in, &out); err != nil {
			return nil, err
		}
		return &out, nil
	}
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	if sess, ok := g.isRemoteSession(sid); ok {
		return g.loadRemoteSessionBlocks(ctx, sess, &in)
	}
	limit := sessionPageLimit(in.GetLimit())
	if g.cfg.Sessions == nil {
		return &clefpb.LoadSessionBlocksResponse{SessionId: sid}, nil
	}
	events, sum, err := g.cfg.Sessions.Page(sid, in.GetBeforeSeq(), in.GetExpectedEpoch(), limit+1)
	if errors.Is(err, sessionlog.ErrHistoryChanged) {
		return nil, historyChanged()
	}
	if err != nil {
		return nil, err
	}
	page := paginateSessionEvents(sid, events, in.GetBeforeSeq(), limit, g.sessionToolFallback(sid))
	if sum.ID != "" {
		page.Epoch, page.Revision, page.LatestSeq = sum.Epoch, sum.Revision(), sum.LastSeq
	}
	g.bindBranchSources(page)
	if in.ResourcesOnly {
		page.Blocks = resourceBlocks(page.Blocks)
	}
	return page, nil
}

func (g *Gateway) bindBranchSources(page *clefpb.LoadSessionBlocksResponse) {
	for _, block := range page.Blocks {
		run := block.GetMeta().GetTurnId()
		if run == "" {
			continue
		}
		if source, ok := g.cfg.Sessions.InheritedTurn(page.SessionId, run); ok {
			block.Meta.SourceSessionId = source.SessionID
		}
	}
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
		blk := envelopeToStreamBlock(ev, fallbackToolID)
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

func payloadFiles(payload map[string]any, key string) []string {
	raw, _ := payload[key].([]any)
	var refs []string
	for _, value := range raw {
		if ref, ok := value.(string); ok {
			refs = append(refs, ref)
		}
	}
	return refs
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
		PayloadOffloaded: ev.AttachmentURI != "" && payloadBool(payload, "offloaded"),
		ResponseCount:    clampInt32(len(ev.Responses)),
		ResponseIndex:    clampInt32(ev.ResponseIndex()),
		AttachmentUri:    attachmentURI,
		Attachments:      payloadFiles(payload, "attachments"),
		AttachmentNames:  payloadFiles(payload, "attachmentNames"),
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
	if ev.Restored {
		meta.CheckpointId = ""
		meta.HasGitCheckpoint = false
	}
	return meta
}

func envelopeToStreamBlock(ev sessionlog.EventEnvelope, fallbackToolID string) *clefpb.StreamBlock {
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
		id = fmt.Sprintf("blk-%s-%d", ev.SessionID, ev.Seq)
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
	}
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

func (g *Gateway) authorizeAgentTurn(
	ctx context.Context,
	conn *peerConn,
	projectID, runID string, req *clefpb.SendPromptRequest,
	skipApproval bool,
) error {
	sessionID, prompt := req.GetSessionId(), req.GetPrompt()
	if skipApproval || !g.sessionNeedsApproval(prompt, sessionID) {
		return nil
	}
	toolID := req.GetToolId()
	if req.GetHandoffConfirmed() || len(req.GetAttachments()) > 0 {
		toolID = ""
	}
	reply, _, err := g.requestApproval(ctx, conn, &clefpb.ApprovalRequest{
		ApprovalId:     "ap-" + runID,
		RunId:          runID,
		SessionId:      sessionID,
		ProjectId:      projectID,
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
		RiskLevel:      riskLevelForPrompt(prompt),
		TargetResource: prompt,
		ImpactScope:    "Execute high-impact agent action in workspace",
	}, toolID, "prompt", req.GetWorkspaceMode(), req.GetAgentProfileId())
	if err == nil && reply.GetGrantScope() != clefpb.GrantScope_GRANT_SCOPE_DENY {
		return nil
	}
	if err != nil {
		return fmt.Errorf("approval rejected: %w", err)
	}
	return errors.New("approval rejected")
}

func (g *Gateway) executeAgentTurn(ctx context.Context, conn *peerConn, runID string, sendReq *clefpb.SendPromptRequest) error {
	return g.executeAgentTurnInternal(ctx, conn, runID, sendReq, false)
}

func (g *Gateway) executeAgentTurnInternal(ctx context.Context, conn *peerConn, runID string, req *clefpb.SendPromptRequest, skipApproval bool) error {
	sid := req.GetSessionId()
	if _, err := g.activeSession(sid); err != nil {
		return err
	}
	ctx, err := g.reserveRun(ctx, runID, req)
	if err != nil {
		return err
	}
	start := time.Now()
	response, err := g.performAgentTurn(ctx, conn, runID, req, skipApproval)
	return g.finishLocalRun(req, runID, err, response.Usage, max(time.Since(start).Milliseconds(), 1))
}

func (g *Gateway) performAgentTurn(ctx context.Context, conn *peerConn, runID string, sendReq *clefpb.SendPromptRequest, skipApproval bool) (parsedCLIOutput, error) {
	sessionID, toolID, prompt := sendReq.GetSessionId(), sendReq.GetToolId(), sendReq.GetPrompt()
	ctx, conn, release := g.bindRun(ctx, conn, runID, sendReq)
	defer release()
	projectID := g.sessionSnapshot(sessionID).GetProjectId()
	defer g.revokeSessionRelayGrants(sessionID)
	if sendReq.GetWorkspaceMode() == "coordinate" {
		defer g.finishDispatch(sessionID, runID)
	}
	if err := g.authorizeAgentTurn(ctx, conn, projectID, runID, sendReq, skipApproval); err != nil {
		return parsedCLIOutput{}, err
	}
	if blocked, reason := g.dispatchHook(ctx, projectID, sessionID, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_MODEL_REQUEST, toolID, map[string]any{"runId": runID, "toolId": toolID, "model": sendReq.GetModel(), "prompt": prompt}); blocked {
		return parsedCLIOutput{}, hookBlockedError(reason)
	}
	if err := ctx.Err(); err != nil {
		return parsedCLIOutput{}, err
	}
	if err := g.markDispatch(sessionID, runID); err != nil {
		return parsedCLIOutput{}, err
	}
	g.applyTurnScope(sendReq)
	blockID := "blk-a-" + runID
	if !g.shouldUseStructuredAdapter(toolID) {
		g.emitFallbackTurnStartedBlock(sessionID, runID, blockID, toolID)
	}
	g.refreshTurnGitCheckpoint(ctx, sessionID, runID, prompt)
	goal := turnGoal(ctx)
	out, streamed, err := g.dispatchAgentTurnBackend(ctx, conn, runID, blockID, goal.modelRequest(sendReq))
	if ctx.Err() != nil {
		return parsedCLIOutput{Usage: out.Usage}, ctx.Err()
	}
	if out.Text == "" && err != nil {
		out.Text = err.Error()
	}
	out.Text = g.scrubber.ScrubString(out.Text)
	visible := goal.visibleText(out.Text)
	g.setSessionLastOutput(sessionID, visible)
	if !streamed {
		g.completeFallbackAssistantBlock(sessionID, runID, blockID, toolID, visible, err != nil)
	}
	return out, err
}

func (g *Gateway) emitFallbackTurnStartedBlock(sessionID, runID, blockID, toolID string) {
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, sessionID, &clefpb.StreamBlock{
		Id: blockID, SessionId: sessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: toolID, Streaming: true,
		Meta:      &clefpb.StreamBlockMeta{TurnId: runID, Phase: defaultFinalAnswerPhase},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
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

func (g *Gateway) completeFallbackAssistantBlock(sessionID, runID, blockID, toolID, scrubbed string, failed bool) {
	extracted := extractA2uiFromCLIOutput(scrubbed)
	prose := extracted.Prose
	if prose != "" {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA, sessionID, &clefpb.ItemDelta{
			SessionId: sessionID, BlockId: blockID, Delta: prose,
		})
	}
	block := &clefpb.StreamBlock{
		Id: blockID, SessionId: sessionID, Role: clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT,
		Kind: clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TEXT, ToolId: toolID, Content: prose,
		Meta:      &clefpb.StreamBlockMeta{TurnId: runID, Phase: defaultFinalAnswerPhase, IsError: failed},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	g.publishCompletedItem(block, sessionlog.BlockText, toolID, strings.TrimSpace(prose) != "" || len(extracted.Surfaces) == 0)
	if len(extracted.Surfaces) > 0 {
		g.emitA2uiSurfaceBlocks(sessionID, runID, toolID, extracted.Surfaces)
	}
}

func (g *Gateway) dispatchAgentTurnBackend(
	ctx context.Context,
	conn *peerConn,
	runID, blockID string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, error) {
	if g.toolExecHook != nil {
		out, err := g.toolExecHook(ctx, sendReq)
		return out, false, err
	}
	if g.shouldUseStructuredAdapter(sendReq.GetToolId()) {
		return g.runStructuredTurn(ctx, conn, runID, blockID, sendReq)
	}
	out, err := g.runSandboxedTool(ctx, runID, sendReq)
	return out, false, err
}

func (g *Gateway) mergeCoordinatorForRun(
	sessionID, toolID, systemPrompt string,
	mcpServers map[string]any,
) (coordRunConfig, string, map[string]any, error) {
	coordCfg, coordMCP, coordErr := g.prepareCoordinatorForRun(sessionID)
	if coordErr != nil {
		return coordRunConfig{}, "", nil, coordErr
	}
	if len(coordMCP) > 0 {
		if mcpServers == nil {
			mcpServers = make(map[string]any, len(coordMCP))
		}
		maps.Copy(mcpServers, coordMCP)
	}
	if coordCfg.SystemPrompt != "" {
		systemPrompt = combinePromptSections(buildCoordinatorPromptForCLI(toolID, coordCfg), systemPrompt)
	}
	return coordCfg, systemPrompt, mcpServers, nil
}

func (g *Gateway) runSandboxedTool(ctx context.Context, runID string, sendReq *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
	turn, err := g.prepareTurnRequest(ctx, runID, sendReq)
	if err != nil {
		return parsedCLIOutput{}, err
	}
	spec := turn.ExecSpecBase
	spec.SessionID = turn.SessionID
	spec.WorkDir = turn.WorkDir
	spec.Binary = turn.BinaryPath
	spec.Env = turn.Env
	spec.EnvUnset = turn.EnvUnset
	prompt := cliPrompt(turn.ToolID, turn.Prompt, turn.SystemPrompt)
	spec.Args = slices.Concat(turn.ExtraArgs, buildToolPromptArgs(turn.ToolID, prompt, turn.Model, turn.Effort, turn.Attachments))
	prepared, err := g.cfg.Driver.Prepare(ctx, spec)
	if err != nil {
		return parsedCLIOutput{}, err
	}
	defer prepared.Cleanup()
	out, err := prepared.Cmd.CombinedOutput()
	if err != nil {
		return formatSandboxedToolError(turn.ToolID, turn.Model, out, err), err
	}
	return parseCLIOutputAndUsage(turn.ToolID, turn.Model, string(out)), nil
}

func formatSandboxedToolError(toolID, model string, out []byte, runErr error) parsedCLIOutput {
	if len(out) == 0 {
		return parsedCLIOutput{Text: runErr.Error()}
	}
	return parseCLIOutputAndUsage(toolID, model, string(out))
}

const agySignedOut = "Antigravity is signed out in this profile."
const agyDisconnected = "Antigravity profile keychain unavailable."

func (g *Gateway) checkAgySandboxAuth(
	ctx context.Context,
	sessionID, profileID, binPath, workDir string,
	envOverlay map[string]string,
	layout *sandbox.SandboxLayout,
) (string, bool) {
	checkCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := layout.CheckProfileKeychain(profileID); err != nil {
		return agyDisconnected, false
	}
	prepared, err := g.cfg.Driver.Prepare(checkCtx, sandbox.ExecSpec{
		SessionID:       sessionID,
		ProfileID:       profileID,
		WorkDir:         workDir,
		Binary:          binPath,
		Args:            []string{"login", "--status"},
		Env:             envOverlay,
		Layout:          layout,
		UserHome:        g.cfg.UserHome,
		ReadOnlyWorkDir: true,
		ProxyURL:        g.ProxyURL(),
	})
	if err != nil {
		return "Cannot check Antigravity login in this sandbox.", false
	}
	defer prepared.Cleanup()
	out, err := prepared.Cmd.CombinedOutput()
	if err == nil {
		return "", true
	}
	if strings.Contains(strings.ToLower(string(out)), "not signed in") {
		return agySignedOut, false
	}
	return "Cannot verify Antigravity login. Check the CLI and connection, then retry.", false
}

func (g *Gateway) resolveRunWorkDir(sessionID string) string {
	sess := g.sessionSnapshot(sessionID)
	if path := sess.GetWorktreePath(); path != "" {
		return path
	}
	return g.ProjectDir(sess.GetProjectId())
}

func (g *Gateway) checkPromptAttachments(sess *clefpb.Session, refs []string) error {
	if len(refs) == 0 {
		return nil
	}
	if sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		return errors.New("remote sessions do not support local attachments")
	}
	remaining := maxAttachmentUploadBytes
	for i, raw := range refs {
		refs[i] = strings.TrimSpace(raw)
		source, err := g.attachmentSource(sess.GetId(), refs[i], remaining)
		if err != nil {
			return err
		}
		remaining -= len(source.data)
	}
	return nil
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

func cliPrompt(toolID, prompt, systemPrompt string) string {
	if strings.EqualFold(toolID, "claude") {
		return prompt
	}
	return combinePromptSections(systemPrompt, prompt)
}

func truncateHistoryEntry(raw string, maxRunes int) string {
	trimmed := strings.TrimSpace(raw)
	runes := []rune(trimmed)
	if len(runes) <= maxRunes {
		return trimmed
	}
	return string(runes[:maxRunes]) + "..."
}

func formatSessionHistoryEntry(blk *clefpb.StreamBlock) (string, bool) {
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
	for i, entry := range slices.Backward(entries) {
		nextTotal := total + len(entry)
		if total > 0 && nextTotal > maxSessionHistoryTotalChars {
			break
		}
		total = nextTotal
		start = i
	}
	return entries[start:]
}

func includeParentContext(history sessionlog.ThreadHistory, toolID string) bool {
	origin := history.Origin
	return origin != nil && origin.Tool == toolID && origin.Context != "" && history.Reviewed == "" && origin.Receiver == history.Latest.Receiver
}

func (g *Gateway) buildRecentSessionHistoryContext(sessionID, currentRunID, toolID string) string {
	sid := strings.TrimSpace(sessionID)
	if sid == "" || g.cfg.Sessions == nil {
		return ""
	}
	history := g.cfg.Sessions.History(sid)
	events := history.Tail
	currentBlockID := "blk-u-" + currentRunID
	entries := make([]string, 0, len(events))
	for _, ev := range events {
		if ev.BlockID == currentBlockID || ev.BlockKind != sessionlog.BlockText {
			continue
		}
		blk := envelopeToStreamBlock(ev, toolID)
		if blk.GetToolId() != toolID {
			entries = entries[:0]
			continue
		}
		if formatted, ok := formatSessionHistoryEntry(blk); ok {
			entries = append(entries, formatted)
		}
	}
	kept := trimHistoryEntriesToBudget(entries)
	if origin := history.Origin; includeParentContext(history, toolID) {
		kept = append([]string{"[Parent conversation. Context only.]\n" + origin.Context}, kept...)
	}
	if history.Reviewed != "" && history.Latest.Tool == toolID {
		kept = append([]string{"[Reviewed handoff. Context only.]\n" + history.Reviewed}, kept...)
	}
	if len(kept) == 0 {
		return ""
	}
	return "[Recent Conversation History in This Session]\n" + strings.Join(kept, "\n\n")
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

func isNonEnvSecretKey(k string) bool {
	return strings.HasPrefix(k, MaasSecretKeyPrefix) ||
		strings.HasPrefix(k, RelaySecretKeyPrefix) ||
		strings.HasPrefix(k, RelayTargetURLKeyPrefix) ||
		strings.HasPrefix(k, connector.SecretKeyPrefix)
}

func buildToolEnvOverlay(
	prepEnv map[string]string,
	ep ComputerUseEndpoint,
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
) ([]string, error) {
	spec := g.buildMaasBindingSpec(sandboxRoot, strings.ToLower(toolID), selectedModel)
	if spec.Mode == "maas" && strings.TrimSpace(spec.APIKey) == "" {
		return nil, fmt.Errorf("missing API key for %s, configure the provider in Settings > Models", spec.ProviderID)
	}
	binding, err := isolation.PrepareCLIMaaSBinding(spec)
	if err != nil || binding == nil {
		return nil, err
	}
	for _, k := range binding.EnvUnset {
		delete(env, k)
	}
	maps.Copy(env, binding.EnvOverlay)
	*args = append(append([]string(nil), binding.CLIArgs...), *args...)
	return binding.EnvUnset, nil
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
	g.stateMu.Lock()
	current := g.sessionsMeta[sid]
	if current == nil {
		g.stateMu.Unlock()
		return
	}
	toolID = fallbackStr(toolID, current.GetToolId())
	if toolID == current.GetToolId() && model == current.GetModel() && effort == current.GetEffort() {
		g.stateMu.Unlock()
		return
	}
	updated := proto.CloneOf(current)
	updated.ToolId, updated.Model, updated.Effort = toolID, model, effort
	updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[sid] = updated
	g.stateMu.Unlock()

	g.savePersistedState()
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

var mergeTiming = regexp.MustCompile(`(?i)\b(before|after) merging([.!?,]|$)`)

var mergeAction = regexp.MustCompile(`(?i)\bmerg(e|es|ing)\b`)

func (g *Gateway) needsTurnApproval(prompt string) bool {
	mode := g.currentPermissionMode()
	if mode == clefpb.PermissionMode_PERMISSION_MODE_STRICT {
		return true
	}
	lower := strings.ToLower(prompt)
	if mergeAction.MatchString(mergeTiming.ReplaceAllString(lower, "")) {
		return true
	}
	for _, kw := range []string{"deploy", "push", "delete", "rm -rf", "migrate", "release", "publish", "drop"} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

func riskLevelForPrompt(prompt string) clefpb.RiskLevel {
	lower := strings.ToLower(prompt)
	for _, kw := range []string{"rm -rf", "drop", "delete", "publish", "deploy", "secret", "key"} {
		if strings.Contains(lower, kw) {
			return clefpb.RiskLevel_RISK_LEVEL_CRITICAL
		}
	}
	return clefpb.RiskLevel_RISK_LEVEL_HIGH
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

func (g *Gateway) resolveMountedRunContext(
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
	if grant, ok := g.cfg.Policy.DiscoveryGrant(); ok && grant.AllowsPathScan() && g.cfg.UserHome != "" {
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

func (g *Gateway) mergeExplicitMountedMCPConfigs(
	mcps []string,
	dst map[string]any,
) (map[string]any, []sandbox.PathGrant) {
	if g.cfg.UserHome == "" {
		return dst, nil
	}
	if grant, ok := g.cfg.Policy.DiscoveryGrant(); !ok || !grant.AllowsPathScan() {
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
			} else if filepath.IsAbs(m.Command) {
				continue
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

func (g *Gateway) effectivePermissionMode(sessionID string) clefpb.PermissionMode {
	if sess := g.sessionSnapshot(sessionID); sess != nil {
		if mode := sess.GetPermissionMode(); mode != clefpb.PermissionMode_PERMISSION_MODE_UNSPECIFIED {
			return mode
		}
	}
	return g.currentPermissionMode()
}
func (g *Gateway) sessionNeedsApproval(prompt, sessionID string) bool {
	return g.effectivePermissionMode(sessionID) == clefpb.PermissionMode_PERMISSION_MODE_STRICT || g.needsTurnApproval(prompt)
}
