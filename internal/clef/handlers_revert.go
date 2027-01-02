package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
)

const maxAutoSessionTitleRunes = 56

type parsedRevertRequest struct {
	sid          string
	checkpointID string
	upToSeq      int64
	revertGit    bool
	revertChat   bool
}

func (g *Gateway) registerRevertHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_SESSION_REVERT] = g.opSessionRevert
}

func isDefaultSessionTitle(title string) bool {
	trimmed := strings.TrimSpace(title)
	return trimmed == "" ||
		strings.EqualFold(trimmed, "New Chat") ||
		strings.EqualFold(trimmed, "New Session")
}

func promptWithoutQuote(prompt string) string {
	if !strings.HasPrefix(prompt, "> ") {
		return prompt
	}
	quote, body, found := strings.Cut(prompt, "\n\n")
	if !found || strings.TrimSpace(body) == "" {
		return prompt
	}
	for line := range strings.SplitSeq(quote, "\n") {
		if !strings.HasPrefix(line, ">") {
			return prompt
		}
	}
	return body
}

func summarizePromptTitle(prompt string) string {
	prompt = promptWithoutQuote(prompt)
	var firstLine string
	for line := range strings.SplitSeq(prompt, "\n") {
		if collapsed := strings.Join(strings.Fields(line), " "); collapsed != "" {
			firstLine = collapsed
			break
		}
	}
	if firstLine == "" {
		return ""
	}
	runes := []rune(firstLine)
	if len(runes) <= maxAutoSessionTitleRunes {
		return firstLine
	}
	return strings.TrimSpace(string(runes[:maxAutoSessionTitleRunes-3])) + "..."
}

func (g *Gateway) maybeAutoNameSession(sid, prompt string) {
	cleanSID := strings.TrimSpace(sid)
	if cleanSID == "" {
		return
	}
	summary := summarizePromptTitle(g.scrubber.ScrubString(prompt))
	if summary == "" {
		return
	}

	var updated *clefpb.Session
	g.stateMu.Lock()
	if orig := g.sessionsMeta[cleanSID]; orig != nil && isDefaultSessionTitle(orig.GetTitle()) {
		updated = proto.CloneOf(orig)
		updated.Title = summary
		updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		g.sessionsMeta[cleanSID] = updated
	}
	g.stateMu.Unlock()
	if updated == nil {
		return
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, cleanSID, updated)
}

func (g *Gateway) captureInitialTurnCheckpoint(ctx context.Context, sid, runID, mode string) (string, string, bool) {
	session := g.sessionSnapshot(sid)
	if mode != workspaceMode && mode != "write" && (session.GetWorkspaceId() != "" || g.isProjectMainChatSession(session)) {
		return "", "", false
	}
	workDir, err := g.turnSnapshotDir(ctx, session)
	if err != nil {
		return "", "", false
	}
	treeSHA, _, ok, err := projects.CreateWorkspaceCheckpoint(ctx, g.cfg.SolirHome, workDir, sid, runID)
	if err != nil {
		slog.Debug("capture git checkpoint skipped", "sessionId", sid, "runId", runID, "err", err)
		return "", workDir, false
	}
	return treeSHA, workDir, ok
}

func (g *Gateway) recordSessionCheckpoint(cp persistedCheckpoint) {
	if cp.SessionID == "" || cp.CheckpointID == "" {
		return
	}
	g.stateMu.Lock()
	list := g.sessionCheckpoints[cp.SessionID]
	replaced := false
	for i := range list {
		if list[i].CheckpointID != cp.CheckpointID {
			continue
		}
		list[i] = mergePersistedCheckpoint(list[i], cp)
		replaced = true
		break
	}
	if !replaced {
		list = append(list, cp)
	}
	g.sessionCheckpoints[cp.SessionID] = list
	g.stateMu.Unlock()
	g.savePersistedState()
}

func mergePersistedCheckpoint(prev, next persistedCheckpoint) persistedCheckpoint {
	out := prev
	if next.AfterTree != "" {
		out.AfterTree = next.AfterTree
	}
	if next.UserEventSeq > 0 {
		out.UserEventSeq = next.UserEventSeq
	}
	if strings.TrimSpace(next.TreeSHA) != "" {
		out.TreeSHA = next.TreeSHA
	}
	if strings.TrimSpace(next.WorkDir) != "" {
		out.WorkDir = next.WorkDir
	}
	if strings.TrimSpace(next.Prompt) != "" {
		out.Prompt = next.Prompt
	}
	if strings.TrimSpace(next.CreatedAt) != "" && out.CreatedAt == "" {
		out.CreatedAt = next.CreatedAt
	}
	return out
}

func (g *Gateway) refreshTurnGitCheckpoint(ctx context.Context, sid, runID, prompt, mode string) {
	cleanSID := strings.TrimSpace(sid)
	cleanRunID := strings.TrimSpace(runID)
	if cleanSID == "" || cleanRunID == "" {
		return
	}
	treeSHA, workDir, ok := g.captureInitialTurnCheckpoint(ctx, cleanSID, cleanRunID, mode)
	if !ok && !g.hasSessionCheckpoint(cleanSID, cleanRunID) {
		g.recordSessionCheckpoint(persistedCheckpoint{
			CheckpointID: cleanRunID,
			SessionID:    cleanSID,
			WorkDir:      workDir,
			Prompt:       g.scrubber.ScrubString(prompt),
			CreatedAt:    time.Now().UTC().Format(time.RFC3339),
		})
		return
	}
	if !ok {
		return
	}
	g.recordSessionCheckpoint(persistedCheckpoint{
		CheckpointID: cleanRunID,
		SessionID:    cleanSID,
		TreeSHA:      treeSHA,
		WorkDir:      workDir,
		Prompt:       g.scrubber.ScrubString(prompt),
		CreatedAt:    time.Now().UTC().Format(time.RFC3339),
	})
}

func (g *Gateway) hasSessionCheckpoint(sid, checkpointID string) bool {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	for _, cp := range g.sessionCheckpoints[sid] {
		if cp.CheckpointID == checkpointID {
			return true
		}
	}
	return false
}

func (g *Gateway) upsertAndPublishSubagent(act *clefpb.SubagentActivity) {
	if act == nil || strings.TrimSpace(act.GetId()) == "" || strings.TrimSpace(act.GetParentSessionId()) == "" {
		return
	}
	merged := act
	if g.orch != nil {
		if upserted := g.orch.UpsertSubagent(act); upserted != nil {
			merged = upserted
		}
	}
	g.savePersistedState()
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_SUBAGENT_UPDATED,
		merged.GetParentSessionId(),
		merged,
	)
}

func (g *Gateway) replayPersistedSubagentsToConn(conn *peerConn) {
	if conn == nil || conn.writer == nil || g.orch == nil {
		return
	}
	items := g.orch.ListAllSubagents()
	if len(items) == 0 {
		return
	}
	var epoch int64
	if g.cfg.Bus != nil {
		epoch = g.cfg.Bus.PublicationEpoch()
	}
	nowMs := time.Now().UTC().UnixMilli()
	for _, item := range items {
		raw, err := proto.Marshal(g.scrubber.ScrubProto(item))
		if err != nil {
			continue
		}
		g.trySendProto(conn, bus.FrameKindSyncDelta, &clefpb.SyncDelta{
			Topic:           clefpb.SyncTopic_SYNC_TOPIC_UNSPECIFIED,
			Epoch:           epoch,
			Seq:             0,
			Op:              clefpb.SyncDeltaOp_SYNC_DELTA_OP_SUBAGENT_UPDATED,
			SessionId:       item.GetParentSessionId(),
			Payload:         raw,
			TimestampUnixMs: nowMs,
		})
	}
}

func parseRevertSessionRequest(in *clefpb.RevertSessionRequest) (parsedRevertRequest, error) {
	sid := strings.TrimSpace(in.GetSessionId())
	if sid == "" {
		return parsedRevertRequest{}, errors.New("session_id is required")
	}
	cpID := strings.TrimSpace(in.GetCheckpointId())
	upToSeq := in.GetUpToSeq()
	if cpID == "" && upToSeq <= 0 {
		return parsedRevertRequest{}, errors.New("checkpoint_id or up_to_seq is required")
	}
	if !in.GetRevertGit() && !in.GetRevertChat() {
		return parsedRevertRequest{}, errors.New("at least one of revert_git or revert_chat is required")
	}
	return parsedRevertRequest{
		sid:          sid,
		checkpointID: cpID,
		upToSeq:      upToSeq,
		revertGit:    in.GetRevertGit(),
		revertChat:   in.GetRevertChat(),
	}, nil
}

func (g *Gateway) opSessionRevert(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "session revert requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.RevertSessionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	parsed, err := parseRevertSessionRequest(&in)
	if err != nil {
		return nil, err
	}
	if _, busy := g.admissions.LoadOrStore(parsed.sid, struct{}{}); busy {
		return nil, errors.New("thread is being prepared")
	}
	defer g.admissions.Delete(parsed.sid)
	if g.sessionStatus(parsed.sid) == "unknown" {
		return nil, errors.New("resolve interrupted run before reverting")
	}
	cp, hasCP, targetSeq, err := g.resolveRevertTarget(parsed)
	if err != nil {
		return nil, err
	}
	if err := validateGitOnlyRevertCheckpoint(parsed, cp, hasCP); err != nil {
		return nil, err
	}
	return g.executeSessionRevert(ctx, parsed, cp, hasCP, targetSeq)
}

func validateGitOnlyRevertCheckpoint(parsed parsedRevertRequest, cp persistedCheckpoint, hasCP bool) error {
	if !parsed.revertGit || parsed.revertChat {
		return nil
	}
	if hasCP && strings.TrimSpace(cp.TreeSHA) != "" {
		return nil
	}
	return fmt.Errorf("checkpoint %q has no git snapshot", fallbackStr(cp.CheckpointID, parsed.checkpointID))
}

func (g *Gateway) stopAndDropSessionForRevert(sid string) {
	if g.cfg.Loop != nil {
		g.cfg.Loop.StopSession(sid)
	}
	g.dropRuntimeSession(sid)
}

func (g *Gateway) executeSessionRevert(
	ctx context.Context,
	parsed parsedRevertRequest,
	cp persistedCheckpoint,
	hasCP bool,
	targetSeq int64,
) (*clefpb.RevertSessionResponse, error) {
	g.stopAndDropSessionForRevert(parsed.sid)
	if g.turnInProgress(parsed.sid) {
		return nil, errors.New("wait for the active run before reverting")
	}

	gitReverted, restoredTreeSHA, filesRestored, err := g.maybeRestoreRevertGit(ctx, parsed, cp, hasCP)
	if err != nil {
		return nil, err
	}

	revertedSeq := targetSeq
	chatReverted := false
	if parsed.revertChat {
		nextSeq, chatErr := g.applyChatRevert(parsed.sid, targetSeq, cp.CheckpointID)
		if chatErr != nil {
			return nil, chatErr
		}
		revertedSeq = nextSeq
		chatReverted = true
	}

	if gitReverted {
		g.publishSessionDiffRefresh(ctx, parsed.sid)
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_REVERTED, parsed.sid, &clefpb.SessionRevertedPayload{
		SessionId:    parsed.sid,
		RevertedSeq:  revertedSeq,
		Epoch:        g.sessionSnapshot(parsed.sid).GetEpoch(),
		CheckpointId: cp.CheckpointID,
		GitReverted:  gitReverted,
		ChatReverted: chatReverted,
	})
	return &clefpb.RevertSessionResponse{
		SessionId:       parsed.sid,
		RevertedSeq:     revertedSeq,
		RestoredTreeSha: restoredTreeSHA,
		FilesRestored:   clampInt32(filesRestored),
		RestoredPrompt:  cp.Prompt,
		GitReverted:     gitReverted,
		ChatReverted:    chatReverted,
	}, nil
}

func (g *Gateway) resolveRevertTarget(parsed parsedRevertRequest) (persistedCheckpoint, bool, int64, error) {
	checkpoints := g.sortedSessionCheckpoints(parsed.sid)
	if parsed.checkpointID != "" {
		for _, cp := range checkpoints {
			if cp.CheckpointID == parsed.checkpointID {
				return cp, true, max(cp.UserEventSeq-1, 0), nil
			}
		}
		return persistedCheckpoint{}, false, 0, fmt.Errorf("checkpoint %q not found for session %q", parsed.checkpointID, parsed.sid)
	}
	for _, cp := range checkpoints {
		if cp.UserEventSeq == parsed.upToSeq {
			return cp, true, max(cp.UserEventSeq-1, 0), nil
		}
	}
	for _, cp := range checkpoints {
		if cp.UserEventSeq > parsed.upToSeq {
			return cp, true, parsed.upToSeq, nil
		}
	}
	if !parsed.revertGit {
		return persistedCheckpoint{}, false, parsed.upToSeq, nil
	}
	return persistedCheckpoint{}, false, 0, fmt.Errorf("no git checkpoint found for session %q at seq %d", parsed.sid, parsed.upToSeq)
}

func (g *Gateway) sortedSessionCheckpoints(sid string) []persistedCheckpoint {
	g.stateMu.RLock()
	list := append([]persistedCheckpoint(nil), g.sessionCheckpoints[sid]...)
	g.stateMu.RUnlock()
	sort.Slice(list, func(i, j int) bool {
		if list[i].UserEventSeq != list[j].UserEventSeq {
			return list[i].UserEventSeq < list[j].UserEventSeq
		}
		return list[i].CheckpointID < list[j].CheckpointID
	})
	return list
}

func (g *Gateway) maybeRestoreRevertGit(
	ctx context.Context,
	parsed parsedRevertRequest,
	cp persistedCheckpoint,
	hasCP bool,
) (bool, string, int, error) {
	if !parsed.revertGit || !hasCP || strings.TrimSpace(cp.TreeSHA) == "" {
		return false, "", 0, nil
	}
	session := g.sessionSnapshot(parsed.sid)
	workDir, dirErr := g.resolveWritableSessionDir(session.GetProjectId(), parsed.sid)
	if dirErr != nil || cp.WorkDir != "" && cp.WorkDir != workDir {
		return false, "", 0, errors.New("checkpoint not in this isolated workspace")
	}
	if workDir == "" {
		return false, "", 0, fmt.Errorf("work directory unavailable for session %q", parsed.sid)
	}
	filesRestored, err := projects.RestoreGitCheckpoint(ctx, workDir, cp.TreeSHA)
	if err != nil {
		return false, "", 0, err
	}
	return true, cp.TreeSHA, filesRestored, nil
}

func (g *Gateway) applyChatRevert(sid string, targetSeq int64, revertedCheckpointID string) (int64, error) {
	revertedSeq := targetSeq
	var updatedSess *clefpb.Session
	if g.cfg.Sessions != nil {
		sum, err := g.cfg.Sessions.TruncateAfterSeq(sid, targetSeq)
		if err != nil {
			return 0, err
		}
		revertedSeq = sum.LastSeq
		updatedSess = g.applyTruncatedSessionMeta(sid, sum.LastSeq, sum.EventCount, sum.PendingApproval)
	}
	if updatedSess != nil {
		history := g.cfg.Sessions.History(sid)
		g.runStateMu.Lock()
		g.sessionActivity[sid] = sessionActivity{status: history.Latest.Status}
		g.runStateMu.Unlock()
		if f := history.Successful; f.ID != "" {
			g.syncSessionRuntimeSelection(sid, f.Tool, f.Model, f.Effort)
		}
		updatedSess = g.sessionSnapshot(sid)
	}
	g.pruneCheckpointsAfterSeq(sid, revertedSeq, revertedCheckpointID)
	g.savePersistedState()
	if updatedSess != nil {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, updatedSess)
	}
	return revertedSeq, nil
}

func (g *Gateway) applyTruncatedSessionMeta(sid string, lastSeq int64, eventCount int, pendingApproval bool) *clefpb.Session {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	orig := g.sessionsMeta[sid]
	if orig == nil {
		return nil
	}
	updated := proto.CloneOf(orig)
	updated.LastSeq = lastSeq
	stopGoal(updated, "changed")
	updated.EventCount = clampInt32(eventCount)
	updated.PendingApproval = pendingApproval
	updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[sid] = updated
	return updated
}

func (g *Gateway) pruneCheckpointsAfterSeq(sid string, keepUpToSeq int64, revertedCheckpointID string) {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	list := g.sessionCheckpoints[sid]
	if len(list) == 0 {
		return
	}
	kept := make([]persistedCheckpoint, 0, len(list))
	for _, cp := range list {
		if revertedCheckpointID != "" && cp.CheckpointID == revertedCheckpointID {
			continue
		}
		if cp.UserEventSeq > keepUpToSeq {
			continue
		}
		kept = append(kept, cp)
	}
	if len(kept) == 0 {
		delete(g.sessionCheckpoints, sid)
		return
	}
	g.sessionCheckpoints[sid] = kept
}

func (g *Gateway) publishSessionDiffRefresh(ctx context.Context, sid string) {
	sess := g.sessionSnapshot(sid)
	var projectID string
	if sess != nil {
		projectID = strings.TrimSpace(sess.GetProjectId())
	}
	rawFiles, err := g.collectProjectDiffFiles(ctx, projectID, sid)
	if err != nil {
		slog.Debug("refresh session diff after revert failed", "sessionId", sid, "err", err)
		return
	}
	files := make([]*clefpb.DiffFile, 0, len(rawFiles))
	for _, f := range rawFiles {
		files = append(files, &clefpb.DiffFile{
			Path:    f.Path,
			Added:   clampInt32(f.Added),
			Deleted: clampInt32(f.Deleted),
			Patch:   g.scrubber.ScrubString(f.Patch),
		})
	}
	resp := &clefpb.ProjectDiffResponse{ProjectId: projectID, Files: files}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_DIFFS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DIFF_UPDATED, sid, resp)
}
