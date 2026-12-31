package clef

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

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

type promptSource interface {
	sessionRequest
	GetAttachments() []string
	GetAttachmentNames() []string
}

func (g *Gateway) promptSession(in promptSource) (*clefpb.Session, []string, error) {
	sess, err := g.activeSession(in.GetSessionId())
	if err != nil {
		return nil, nil, err
	}
	if err := g.checkPromptAttachments(sess, in.GetAttachments()); err != nil {
		return nil, nil, err
	}
	return sess, g.attachmentLabels(in.GetAttachmentNames(), len(in.GetAttachments())), nil
}

func (g *Gateway) prepareSessionSend(in *clefpb.SendPromptRequest) (*clefpb.Session, error) {
	in.Prompt = strings.TrimSpace(in.GetPrompt())
	if in.Prompt == "" {
		return nil, errors.New("prompt is required")
	}
	sess, labels, err := g.promptSession(in)
	if err != nil {
		return nil, err
	}
	in.SessionId = sess.GetId()
	in.AttachmentNames = labels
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
	ctx, err := g.projectActionContext(ctx, conn, &in, req.GetIdempotencyKey())
	if err != nil {
		return nil, err
	}
	if requiresLocalSubmission(&in) {
		if err := requireLocalIPCPeer(conn, "editing and handoff require the local host"); err != nil {
			return nil, err
		}
	}
	in.WorkspaceMode = cmp.Or(in.WorkspaceMode, "read")
	if hostID := g.sshHostForSession(in.GetSessionId()); hostID != "" {
		if projectAction(&in) {
			return nil, errors.New("suggestions require a local project")
		}
		in.AllowPrediction = false
		var out clefpb.SendPromptResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &in, &out); err != nil {
			return nil, err
		}
		return &out, nil
	}
	return g.sendSessionPrompt(ctx, conn, &in, req.GetIdempotencyKey())
}

func requiresLocalSubmission(in *clefpb.SendPromptRequest) bool {
	return in.WorkspaceMode == "write" || dispatchMode(in.WorkspaceMode) || in.HandoffConfirmed
}

func (g *Gateway) sendSessionPrompt(ctx context.Context, conn *peerConn, in *clefpb.SendPromptRequest, key string) (*clefpb.SendPromptResponse, error) {
	return g.sendRoutedPrompt(ctx, conn, in, key, nil)
}

func workspaceSource(conn *peerConn, route *bridgeindex.IMRoute) bool {
	return route == nil && conn != nil && localReviewPeer(conn.peer)
}

func (g *Gateway) sendRoutedPrompt(ctx context.Context, conn *peerConn, in *clefpb.SendPromptRequest, key string, route *bridgeindex.IMRoute) (*clefpb.SendPromptResponse, error) {
	if in.GetWorkspaceMode() == workspaceMode && !workspaceSource(conn, route) {
		return nil, nativeHostRequired("workspace execution requires the local host")
	}
	sess, err := g.prepareSessionSend(in)
	if err != nil {
		return nil, err
	}
	if sess.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
		if dispatchMode(in.GetWorkspaceMode()) || projectAction(in) {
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
	if !explicitProjectAction(ctx, in) {
		return nil, errors.New("project actions require explicit local submission")
	}
	sid, prompt, toolID := in.SessionId, in.Prompt, in.ToolId
	sess, err := g.activeSession(sid)
	if err != nil {
		return nil, err
	}
	if previous, err := g.promptLookup(in, key); err != nil || previous != nil {
		return previous, err
	}
	fact, err := g.prepareAcceptedFact(ctx, sess, in)
	if err != nil {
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
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := g.bindPromptRoute(sid, route); err != nil {
		return nil, err
	}
	return g.acceptLocalPrompt(ctx, conn, in, key, sess, fact)
}

func (g *Gateway) acceptLocalPrompt(ctx context.Context, conn *peerConn, in *clefpb.SendPromptRequest, key string, sess *clefpb.Session, fact *sessionlog.RunFact) (*clefpb.SendPromptResponse, error) {
	sid, prompt, toolID, hookProjectID := in.SessionId, in.Prompt, in.ToolId, sess.ProjectId
	runID := fact.ID
	grant, err := g.coordinatorGrant(sess, in)
	if err != nil {
		return nil, err
	}
	permission, err := g.submissionPermission(ctx, conn, in)
	if err != nil {
		return nil, err
	}
	payload, err := g.submissionPayload(sess, in, runID, permission, grant)
	if err != nil {
		return nil, err
	}
	treeSHA, workDir, hasGit := g.captureInitialTurnCheckpoint(ctx, sid, runID, "")
	scrubbed := g.scrubber.ScrubString(prompt)
	goal := turnGoal(ctx)
	payload["role"], payload["phase"], payload["content"] = "user", goal.phase, scrubbed
	payload["turnId"], payload["cli"] = runID, toolID
	payload["attachments"], payload["attachmentNames"] = in.GetAttachments(), in.AttachmentNames
	payload["checkpointId"], payload["hasGitCheckpoint"] = runID, hasGit
	payload["verifyScriptSHA256"] = in.GetVerifyScriptSha256()
	if err := g.reserveWatchedRepair(ctx, permission.repair, runID); err != nil {
		return nil, err
	}
	response, duplicate, err := g.recordUserEvent(sessionlog.AppendInput{
		Replace: replacementFor(in), Run: fact, SessionID: sid, Title: sess.GetTitle(), ProjectID: hookProjectID, CLI: toolID,
		Type: "chat.prompt", BlockID: "blk-u-" + runID, BlockKind: sessionlog.BlockText,
		IdempotencyKey: key,
		Payload:        payload,
	})
	if err != nil || duplicate {
		failure := err
		if duplicate {
			failure = errors.New("duplicate request already recorded")
		}
		g.finishThreadBatch(in, runID, failure)
		return response, err
	}
	if branch, batch := verificationIntent(in.WorkspaceMode, prompt, goal.phase); branch || batch {
		g.clearVerifiedChange(sid)
	}
	g.maybeAutoNameSession(sid, scrubbed)
	g.recordSessionCheckpoint(persistedCheckpoint{
		CheckpointID: runID, SessionID: sid, UserEventSeq: response.GetUserEventSeq(),
		TreeSHA: treeSHA, WorkDir: workDir, Prompt: scrubbed,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	if err := g.resetCoordinationBudget(in); err != nil {
		g.finishThreadBatch(in, runID, err)
		return nil, errors.Join(err, g.appendPhase(sid, runID, sessionlog.RunFailed))
	}
	in.Prompt = prompt
	if submitErr := g.submitAcceptedTurn(permission, runID, in, goal, grant); submitErr != nil {
		g.finishThreadBatch(in, runID, submitErr)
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
	return g.submitAcceptedTurn(g.permissionFor(conn, in), runID, in, goalTurn{}, nil)
}

func (g *Gateway) submitAcceptedTurn(permission agentRun, runID string, in *clefpb.SendPromptRequest, goal goalTurn, grant *coordinationGrant) error {
	sid := in.GetSessionId()
	runCtx, err := g.reserveRun(g.baseCtx, runID, in)
	if err != nil {
		return err
	}
	conn := permission.peer
	runCtx = context.WithValue(runCtx, agentRunKey{}, permission)
	runCtx = g.bindCoordinationGrant(runCtx, in, grant)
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
		err := g.finishLocalRun(in, runID, execErr, response.Usage, out.elapsed)
		g.finishThreadBatch(in, runID, err)
		return err
	})
	if err != nil {
		out.err = g.finishLocalRun(in, runID, err, nil, 0)
		g.asyncWG.Go(func() { g.afterSubmittedTurn(conn, sid, out) })
		return out.err
	}
	g.asyncWG.Go(func() {
		out.err = <-result
		if !started {
			g.finishThreadBatch(in, runID, out.err)
			out.err = g.finishLocalRun(in, runID, out.err, nil, 0)
		}
		if out.err != nil {
			slog.Debug("session turn ended", "runId", runID, "err", out.err)
		}
		g.afterSubmittedTurn(conn, sid, out)
	})
	return nil
}

func (g *Gateway) prepareAcceptedFact(ctx context.Context, sess *clefpb.Session, in *clefpb.SendPromptRequest) (*sessionlog.RunFact, error) {
	if err := g.validateCoordinationOwner(sess, in); err != nil {
		return nil, err
	}
	prefix := "run-"
	if _, ok := ctx.Value(repairContextKey{}).(*repairLaunch); ok {
		prefix = repairRunPrefix
	}
	fact := g.acceptedFact(fmt.Sprintf("%s%d", prefix, time.Now().UTC().UnixNano()), in)
	if err := g.checkPromptHistory(sess, in, fact); err != nil {
		return nil, err
	}
	if err := g.checkHandoffRevision(ctx, sess, in); err != nil {
		return nil, err
	}
	if err := g.prepareLocalTurn(ctx, sess, in); err != nil {
		return nil, err
	}
	return fact, nil
}

func (g *Gateway) resetCoordinationBudget(in *clefpb.SendPromptRequest) error {
	if !dispatchMode(in.WorkspaceMode) && in.WorkspaceMode != startThreadsMode {
		return nil
	}
	return g.commitCoordination(func(s *orchestration.Ledger) error {
		delete(s.Depths, in.SessionId)
		return nil
	})
}

func (g *Gateway) submissionPayload(sess *clefpb.Session, in *clefpb.SendPromptRequest, runID string, permission agentRun, grant *coordinationGrant) (map[string]any, error) {
	payload := map[string]any{"runPermission": permission.mode}
	if grant != nil {
		payload["coordinationLimits"] = grant.limits
	}
	if in.GetWorkspaceMode() == startThreadsMode {
		review, err := g.claimThreadBatch(sess, in, runID)
		if err != nil {
			return nil, err
		}
		payload["threadRequest"] = review
	}
	return payload, nil
}
