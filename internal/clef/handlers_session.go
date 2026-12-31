package clef

import (
	"context"
	"errors"
	"fmt"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
	"log/slog"
	"slices"
	"strings"
	"time"
)

const (
	defaultSessionSearchLimit = 20
	maxSessionSearchLimit     = 100
)

const sessionCompactionStarted = "compaction_started"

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
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_PREDICTION] = g.opSessionPrediction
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

func (g *Gateway) opSessionCreate(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CreateSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.WorkspaceBranch != "" || in.WorkspaceId != "" {
		return g.createWorkspaceSession(ctx, conn, &in, req.GetIdempotencyKey())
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
		if in.WorkspaceBranch != "" || in.WorkspaceId != "" {
			return nil, errors.New("workspaces require a local project")
		}
		return g.createRemoteSessionMeta(in)
	}
	title := fallbackStr(in.GetTitle(), "New Session")
	toolID := g.resolveProfileDefaultTool(in.GetAgentProfileId(), in.GetToolId())
	parentID := strings.TrimSpace(in.GetParentSessionId())
	mode := "current"
	switch {
	case in.WorkspaceBranch != "" || in.WorkspaceId != "":
		mode = workspaceMode
	case in.GetUseWorktree():
		mode = "new_worktree"
		if projectID != "" && parentID == "" {
			parentID = g.projectMainSessionID(projectID)
		}
	}
	sess := &clefpb.Session{
		Id:               id,
		Title:            title,
		ProjectId:        projectID,
		AgentProfileId:   in.GetAgentProfileId(),
		SandboxProfileId: fallbackStr(in.GetSandboxProfileId(), g.activeSandboxProfileID()),
		ParentSessionId:  parentID,
		WorkspaceId:      in.WorkspaceId,
		Branch:           in.WorkspaceBranch,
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
	g.dropRuntimeSession(sid)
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

func (g *Gateway) editSessionMetadata(sid string, apply func(*clefpb.Session) error) (*clefpb.Session, error) {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	orig := g.sessionsMeta[sid]
	if orig == nil {
		return nil, fmt.Errorf("session %q not found", sid)
	}
	sess := proto.CloneOf(orig)
	if err := apply(sess); err != nil {
		return nil, err
	}
	sess.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[sid] = sess
	return sess, nil
}

func (g *Gateway) saveSessionUpdate(sid string, sess *clefpb.Session) *clefpb.Session {
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, sess)
	return sess
}

func (g *Gateway) updateSessionSetting(req *clefpb.RpcRequest, in sessionRequest, apply func(*clefpb.Session)) (proto.Message, error) {
	sid, err := parseSessionRequest(req, in)
	if err != nil {
		return nil, err
	}
	sess, err := g.editSessionMetadata(sid, func(sess *clefpb.Session) error { apply(sess); return nil })
	if err != nil {
		return nil, err
	}
	return g.saveSessionUpdate(sid, sess), nil
}

func (g *Gateway) checkSessionArchiveLocked(sid string, sess *clefpb.Session, archived bool) error {
	if archived && g.turnInProgress(sid) {
		return errors.New("stop the active turn before archiving")
	}
	if archived && g.projectsMeta[sess.GetProjectId()].GetMainSessionId() == sid {
		return errors.New("archive the project to archive its main session")
	}
	if !archived && sess.Archived && sess.WorkspaceId == sid {
		return g.checkWorkspaceNameLocked(sess)
	}
	return nil
}

func (g *Gateway) opSessionSetArchived(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetSessionArchivedRequest
	sid, err := parseSessionRequest(req, &in)
	if err != nil {
		return nil, err
	}
	sess, err := g.editSessionMetadata(sid, func(sess *clefpb.Session) error {
		if err := g.checkSessionArchiveLocked(sid, sess, in.GetArchived()); err != nil {
			return err
		}
		sess.Archived = in.GetArchived()
		if sess.Archived {
			stopGoal(sess, "archived")
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if in.GetArchived() {
		g.revokeSessionRelayGrants(sid)
		g.dropRuntimeSession(sid)
	}
	return g.saveSessionUpdate(sid, sess), nil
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
	if _, busy := g.admissions.LoadOrStore(sid, struct{}{}); busy {
		return nil, historyChanged()
	}
	defer g.admissions.Delete(sid)
	sess, err := g.activeSession(sid)
	if err != nil {
		return nil, err
	}
	if !g.localThread(sess) || g.turnInProgress(sid) || !compactTargetMatches(&in, sess) {
		return nil, historyChanged()
	}
	if blocked, reason := g.dispatchHook(ctx, sess.ProjectId, sid, clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_COMPACT, sess.ToolId, map[string]any{"toolId": sess.ToolId}); blocked {
		return nil, hookBlockedError(reason)
	}
	if !sess.CompactReady {
		return nil, errors.New("context compaction requires an active supported thread")
	}
	if err := g.adapters.CompactThread(ctx, sess.ToolId, sid); err != nil {
		return nil, err
	}
	return &clefpb.TurnEvent{SessionId: sid, ToolId: sess.ToolId, Status: sessionCompactionStarted}, nil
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
		limit = defaultSessionSearchLimit
	}
	if limit > maxSessionSearchLimit {
		limit = maxSessionSearchLimit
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

func compactTargetMatches(in *clefpb.CompactSessionRequest, s *clefpb.Session) bool {
	return in.ExpectedToolId != "" && in.ExpectedToolId == s.ToolId && in.ExpectedRevision == s.Revision
}
