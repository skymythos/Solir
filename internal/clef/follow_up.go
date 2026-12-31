package clef

import (
	"context"
	"errors"
	"hash/crc32"
	"log/slog"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func (g *Gateway) lockQueue(sid string) func() {
	lock := &g.followUps[crc32.ChecksumIEEE([]byte(sid))%64]
	lock.Lock()
	return lock.Unlock
}

func (g *Gateway) followUpRun(sid, id string) *clefpb.TurnEvent {
	run := g.runSnapshot(sid)
	if run == nil || id == "" || run.RunId != id || !slices.Contains([]string{sessionlog.RunAccepted, sessionlog.RunRunning, runWaitingApproval}, run.Status) {
		return nil
	}
	return run
}

func (g *Gateway) checkQueueMutation(conn *peerConn, sess *clefpb.Session, in *clefpb.SessionQueueUpsertRequest) error {
	f := in.FollowUp
	if f == nil && !hasBoundMessage(g.orch.ListQueue(sess.Id)) {
		return nil
	}
	if err := requireLocalIPCPeer(conn, "follow-ups require the local host"); err != nil {
		return err
	}
	if f == nil {
		return nil
	}
	if in.Mutation != clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE || !isSingleSafeSegment(in.ItemId) {
		return errors.New("invalid follow-up identity")
	}
	if g.cfg.Sessions == nil || g.followUpRun(sess.Id, f.RunId) == nil {
		return errors.New("turn changed")
	}
	prev := g.cfg.Sessions.History(sess.Id).Latest
	if prev.ID != f.RunId || !g.queueDestination(sess, prev, f) {
		return errors.New("follow-up requires the same local thread settings")
	}
	if _, ok := g.cfg.Sessions.RecordedEvent(sess.Id, "queue-"+in.ItemId); ok {
		return errors.New("follow-up already delivered")
	}
	return nil
}

func hasBoundMessage(queue []*clefpb.QueuedMessage) bool {
	return slices.ContainsFunc(queue, func(item *clefpb.QueuedMessage) bool { return item.FollowUp != nil || item.Uncertain })
}

func (g *Gateway) localThread(sess *clefpb.Session) bool {
	return g.sshHostForSession(sess.Id) == "" && sess.ExecutionEnv != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE
}

func (g *Gateway) sameDestination(sess *clefpb.Session, prev sessionlog.RunFact, f *clefpb.FollowUpContext) bool {
	return prev.Mode != proposeMode && g.queueDestination(sess, prev, f)
}

func (g *Gateway) queueDestination(sess *clefpb.Session, prev sessionlog.RunFact, f *clefpb.FollowUpContext) bool {
	if prev.Mode != f.WorkspaceMode || prev.Tool != f.ToolId || prev.Role != f.GetAgentProfileId() {
		return false
	}
	switch prev.Mode {
	case workspaceMode, "coordinate", startThreadsMode:
		return false
	case proposeMode:
		return g.localCoordinator(sess) && prev.ID == f.RunId && prev.Epoch == sess.Epoch && !prev.Restored && prev.Role == sess.AgentProfileId && prev.Receiver == g.receiver(&clefpb.SendPromptRequest{SessionId: sess.Id, ToolId: f.ToolId})
	default:
		return g.localThread(sess)
	}
}

func (g *Gateway) advanceQueue(ctx context.Context, conn *peerConn, sid, runID string) error {
	items := g.orch.ListQueue(sid)
	if len(items) == 0 || items[0].SessionId != sid || items[0].FollowUp.GetRunId() != runID || items[0].Uncertain {
		return nil
	}
	return g.sendQueueTurn(ctx, conn, items[0], runID, false)
}

func completedRun(run *clefpb.TurnEvent, id string) bool {
	return run.GetStatus() == sessionlog.RunDone && run.GetRunId() == id
}

func queuedPrompt(item *clefpb.QueuedMessage) *clefpb.SendPromptRequest {
	in := &clefpb.SendPromptRequest{SessionId: item.SessionId, Prompt: item.Prompt, Model: item.Model, Effort: item.Effort, Attachments: item.Attachments, AttachmentNames: item.AttachmentNames, WorkspaceMode: "read"}
	if f := item.FollowUp; f != nil {
		in.ToolId = f.ToolId
		in.WorkspaceMode = f.WorkspaceMode
		in.MountedSkills = f.MountedSkills
		in.MountedMcps = f.MountedMcps
		in.CollaborationMode = f.CollaborationMode
		in.AgentProfileId = f.AgentProfileId
	}
	return in
}

func (g *Gateway) sendQueueTurn(ctx context.Context, conn *peerConn, item *clefpb.QueuedMessage, after string, resume bool) error {
	if err := requireLocalIPCPeer(conn, "follow-ups require the local host"); err != nil {
		return err
	}
	sid := item.SessionId
	if _, busy := g.admissions.LoadOrStore(sid, struct{}{}); busy {
		return errors.New("another turn is being prepared")
	}
	defer g.admissions.Delete(sid)
	run := g.runSnapshot(sid)
	if after != "" && !completedRun(run, after) {
		return errors.New("turn changed")
	}
	in := queuedPrompt(item)
	sess, err := g.prepareSessionSend(in)
	if err != nil {
		return err
	}
	if !g.localThread(sess) || !g.validQueuedTarget(sess, item) {
		return errors.New("thread settings changed")
	}
	ctx, err = g.projectActionContext(ctx, conn, in, "")
	if err != nil {
		return err
	}
	receipt, err := g.sendLocalPrompt(ctx, conn, in, "queue-"+item.Id, nil)
	if err != nil {
		return err
	}
	if receipt.GetRunId() == "" {
		return errors.New("missing turn receipt")
	}
	if resume {
		after = item.FollowUp.GetRunId()
	}
	g.completeQueueItem(item, after, receipt.RunId)
	return nil
}

func (g *Gateway) completeQueueItem(item *clefpb.QueuedMessage, after, next string) {
	snapshot := g.orch.CompleteQueueItem(item, after, next)
	sid := item.SessionId
	g.savePersistedState()
	g.publishQueue(sid, snapshot)
}

func (g *Gateway) opSessionSteer(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SessionSteerRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	sess, err := g.activeSession(in.SessionId)
	if err != nil {
		return nil, err
	}
	defer g.lockQueue(sess.Id)()
	if in.ExpectedRunId != "" || in.QueueItemId != "" {
		if err := requireLocalIPCPeer(conn, "follow-ups require the local host"); err != nil {
			return nil, err
		}
	}
	if in.QueueItemId != "" {
		return g.sendQueueItem(ctx, conn, sess, &in)
	}
	item := &clefpb.QueuedMessage{SessionId: sess.Id, Prompt: strings.TrimSpace(in.Prompt), Id: req.IdempotencyKey}
	if item.Prompt == "" {
		return nil, errors.New("prompt is required")
	}
	return g.deliverSteer(sess, item, &in)
}

func (g *Gateway) sendQueueItem(ctx context.Context, conn *peerConn, sess *clefpb.Session, in *clefpb.SessionSteerRequest) (proto.Message, error) {
	item := g.queuedMessage(sess.Id, in.QueueItemId, in.Prompt)
	if item == nil || item.Uncertain {
		return nil, errors.New("queued message changed or unresolved")
	}
	if in.ExpectedRunId == "" {
		if err := g.sendQueueTurn(ctx, conn, item, "", item.FollowUp.GetWorkspaceMode() == proposeMode); err != nil {
			return nil, err
		}
		return &clefpb.SessionSteerResponse{Delivered: true, QueueItemId: item.Id}, nil
	}
	if len(item.Attachments) > 0 || item.FollowUp.GetRunId() != in.ExpectedRunId {
		return nil, errors.New("cannot steer with this message")
	}
	if !g.canSteerQueued(sess, item) {
		return nil, errors.New("queued follow-up requires a new turn")
	}
	return g.deliverSteer(sess, item, in)
}

func (g *Gateway) canSteerQueued(sess *clefpb.Session, item *clefpb.QueuedMessage) bool {
	if g.cfg.Sessions == nil || item.FollowUp == nil {
		return false
	}
	prev := g.cfg.Sessions.History(sess.Id).Latest
	return prev.ID == item.FollowUp.RunId && g.sameDestination(sess, prev, item.FollowUp) &&
		prev.Model == item.Model && prev.Effort == item.Effort
}

func (g *Gateway) queuedMessage(sid, id, prompt string) *clefpb.QueuedMessage {
	item := orchestration.FindQueued(g.orch.ListQueue(sid), id)
	if item == nil || item.SessionId != sid || item.Prompt != prompt {
		return nil
	}
	return item
}

func (g *Gateway) deliverSteer(sess *clefpb.Session, item *clefpb.QueuedMessage, in *clefpb.SessionSteerRequest) (*clefpb.SessionSteerResponse, error) {
	sid := sess.Id
	if _, busy := g.admissions.LoadOrStore(sid, struct{}{}); busy {
		return nil, errors.New("another turn is being prepared")
	}
	defer g.admissions.Delete(sid)
	if in.ExpectedRunId == "" {
		return g.legacySteer(sid, item.Prompt)
	}
	run := g.followUpRun(sid, in.ExpectedRunId)
	if run == nil || g.cfg.Sessions == nil || g.adapters == nil {
		return nil, errors.New("turn changed")
	}
	if !isSingleSafeSegment(item.Id) {
		return nil, errors.New("missing follow-up identity")
	}
	key := "queue-" + item.Id
	if ev, ok := g.cfg.Sessions.RecordedEvent(sid, key); ok {
		previous := envelopeToStreamBlock(ev, run.ToolId)
		if ev.BlockID != "blk-steer-"+item.Id || previous.Content != g.scrubber.ScrubString(item.Prompt) || previous.GetMeta().GetTurnId() != in.ExpectedRunId {
			return nil, errors.New("follow-up already used")
		}
		return &clefpb.SessionSteerResponse{Delivered: true}, nil
	}
	if err := g.claimSteer(sess, item, in); err != nil {
		return nil, err
	}
	return g.submitSteer(sess, run, item, key)
}

func (g *Gateway) claimSteer(sess *clefpb.Session, item *clefpb.QueuedMessage, in *clefpb.SessionSteerRequest) error {
	sid := item.SessionId
	if in.QueueItemId == "" {
		prev := g.cfg.Sessions.History(sid).Latest
		f := in.FollowUp
		if f == nil {
			f = &clefpb.FollowUpContext{RunId: prev.ID, ToolId: prev.Tool, WorkspaceMode: prev.Mode, AgentProfileId: &prev.Role}
		}
		if prev.ID != in.ExpectedRunId || f.RunId != prev.ID || !g.sameDestination(sess, prev, f) {
			return errors.New("turn changed")
		}
		item.FollowUp = f
		item.Model = prev.Model
		item.Effort = prev.Effort
		if _, err := g.orch.MutateQueue(&clefpb.SessionQueueUpsertRequest{SessionId: sid, Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE, ItemId: item.Id, Prompt: item.Prompt, FollowUp: item.FollowUp, Model: item.Model, Effort: item.Effort}); err != nil {
			return err
		}
	}
	return g.setSteerPending(item, true)
}

func steerNotSubmitted(err error) bool {
	return errors.Is(err, adapters.ErrSteerNotSupported) || errors.Is(err, adapters.ErrSessionNotActive)
}

func (g *Gateway) submitSteer(sess *clefpb.Session, run *clefpb.TurnEvent, item *clefpb.QueuedMessage, key string) (*clefpb.SessionSteerResponse, error) {
	sid := item.SessionId
	err := g.adapters.Steer(sid, item.Prompt)
	if steerNotSubmitted(err) {
		if err := g.setSteerPending(item, false); err != nil {
			return nil, err
		}
		return &clefpb.SessionSteerResponse{QueuedInstead: true, QueueItemId: item.Id}, nil
	}
	if err != nil {
		g.publishQueue(sid, g.orch.ListQueue(sid))
		return nil, err
	}
	ev, duplicate, err := g.cfg.Sessions.Append(sessionlog.AppendInput{SessionID: sid, Title: sess.Title, ProjectID: sess.ProjectId, CLI: run.ToolId, Type: "chat.steer", BlockID: "blk-steer-" + item.Id, BlockKind: sessionlog.BlockText, IdempotencyKey: key, Payload: map[string]any{"role": "user", "content": g.scrubber.ScrubString(item.Prompt), "turnId": run.RunId, "cli": run.ToolId}})
	if err != nil {
		g.publishQueue(sid, g.orch.ListQueue(sid))
		return nil, err
	}
	if !duplicate {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sid, envelopeToStreamBlock(ev, run.ToolId))
	}
	g.completeQueueItem(item, "", "")
	return &clefpb.SessionSteerResponse{Delivered: true}, nil
}

func (g *Gateway) setSteerPending(item *clefpb.QueuedMessage, pending bool) error {
	snapshot, err := g.orch.SetSteerPending(item, pending)
	if err != nil {
		return err
	}
	if err := g.writePersistedState(); err != nil {
		g.publishQueue(item.SessionId, snapshot)
		return err
	}
	if !pending {
		g.publishQueue(item.SessionId, snapshot)
	}
	return nil
}

func (g *Gateway) legacySteer(sid, prompt string) (*clefpb.SessionSteerResponse, error) {
	if g.cfg.Sessions != nil && slices.Contains([]string{proposeMode, startThreadsMode, workspaceMode, "coordinate"}, g.cfg.Sessions.History(sid).Latest.Mode) {
		return nil, errors.New("project follow-ups require a new turn")
	}
	if g.adapters != nil {
		err := g.adapters.Steer(sid, prompt)
		if err == nil {
			return &clefpb.SessionSteerResponse{Delivered: true}, nil
		}
		if !steerNotSubmitted(err) {
			return nil, err
		}
	}
	resp, err := g.mutateSessionQueue(&clefpb.SessionQueueUpsertRequest{SessionId: sid, Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE, Prompt: prompt})
	if err != nil {
		return nil, err
	}
	return &clefpb.SessionSteerResponse{QueuedInstead: true, QueueItemId: resp.Items[len(resp.Items)-1].Id}, nil
}

func (g *Gateway) advanceReviewedThreads(wakeup orchestration.Wake) {
	for _, item := range wakeup.Summaries {
		if item.AfterReview != nil {
			item.AfterReview(item)
		}
	}
}

func (g *Gateway) advanceChildQueue(summary orchestration.Summary, conn *peerConn) {
	if conn == nil || summary.Status != sessionlog.RunDone || g.baseCtx.Err() != nil {
		return
	}
	defer g.lockQueue(summary.ThreadID)()
	if err := g.advanceQueue(g.baseCtx, conn, summary.ThreadID, summary.RunID); err != nil {
		slog.Warn("thread follow-up paused", "runId", summary.RunID, "err", err)
	}
}

func (g *Gateway) lockQueueTransfer(from, to string) func() {
	a, b := crc32.ChecksumIEEE([]byte(from))%64, crc32.ChecksumIEEE([]byte(to))%64
	if a == b {
		return g.lockQueue(from)
	}
	lo, hi := &g.followUps[min(a, b)], &g.followUps[max(a, b)]
	lo.Lock()
	hi.Lock()
	return func() { hi.Unlock(); lo.Unlock() }
}

func (g *Gateway) sideQueueItem(parent, child *clefpb.Session, in *clefpb.ForkSessionRequest) (*clefpb.QueuedMessage, error) {
	if !child.SideChat || g.orch == nil || g.cfg.Sessions == nil || !isSingleSafeSegment(in.QueueItemId) {
		return nil, historyChanged()
	}
	item := g.queuedMessage(parent.Id, in.QueueItemId, in.QueuePrompt)
	if item == nil || item.Uncertain || item.FollowUp.GetRunId() != in.QueueRunId {
		return nil, historyChanged()
	}
	if _, done := g.cfg.Sessions.RecordedEvent(parent.Id, "queue-"+item.Id); done {
		return nil, historyChanged()
	}
	if item.FollowUp != nil && !g.sameDestination(parent, g.cfg.Sessions.History(parent.Id).Latest, item.FollowUp) {
		return nil, historyChanged()
	}
	return g.copyQueuedItem(item, parent, child)
}

func (g *Gateway) copyQueuedItem(item *clefpb.QueuedMessage, parent, child *clefpb.Session) (*clefpb.QueuedMessage, error) {
	for i, ref := range item.Attachments {
		copied, err := g.copyForkAttachment(parent.Id, child.Id, ref)
		if err != nil {
			return nil, err
		}
		item.Attachments[i] = copied
	}
	item.Position = 0
	item.SessionId = child.Id
	if item.FollowUp != nil {
		item.FollowUp.RunId = ""
		item.FollowUp.WorkspaceMode = sideMode(child)
	}
	return item, nil
}

func sideMode(s *clefpb.Session) string {
	if s.ProjectId == "" {
		return "discuss"
	}
	return "read"
}

func (g *Gateway) prepareQueuedBranch(ctx context.Context, parent, child *clefpb.Session, in *clefpb.ForkSessionRequest) error {
	defer g.lockQueueTransfer(parent.Id, child.Id)()
	item, err := g.sideQueueItem(parent, child, in)
	if err != nil {
		return err
	}
	if err := g.prepareBranch(ctx, parent, child, in); err != nil {
		return err
	}
	if err := g.moveToChild(parent.Id, item); err != nil {
		g.stateMu.Lock()
		delete(g.sessionsMeta, child.Id)
		g.stateMu.Unlock()
		return err
	}
	return nil
}

func (g *Gateway) moveToChild(sid string, item *clefpb.QueuedMessage) error {
	retained, err := g.orch.TransferQueued(sid, item, g.writePersistedState)
	if err != nil {
		return err
	}
	g.publishQueue(sid, retained)
	g.publishQueue(item.SessionId, []*clefpb.QueuedMessage{item})
	return nil
}

func (g *Gateway) validQueuedTarget(sess *clefpb.Session, item *clefpb.QueuedMessage) bool {
	f := item.FollowUp
	if f == nil {
		return true
	}
	if sess.SideChat && f.RunId == "" {
		return f.ToolId == sess.ToolId && f.WorkspaceMode == sideMode(sess) && f.GetAgentProfileId() == sess.AgentProfileId
	}
	if g.cfg.Sessions == nil {
		return false
	}
	if f.WorkspaceMode == proposeMode && (item.Uncertain || item.Position != 0 || !g.validRuntimeOptions(item.Model, item.Effort)) {
		return false
	}
	return g.queueDestination(sess, g.cfg.Sessions.History(sess.Id).Latest, f)
}
