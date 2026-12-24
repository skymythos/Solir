package clef

import (
	"context"
	"errors"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func historyChanged() error {
	return &RemoteRPCError{Code: clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION, Reason: "HISTORY_CHANGED", I18NKey: "err.history_changed", Detail: "This conversation changed. Reload it before editing."}
}

func (g *Gateway) opSessionRevise(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if conn == nil || !localReviewPeer(conn.peer) {
		return nil, nativeHostRequired("revising history requires the local host")
	}
	var in clefpb.SendPromptRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	if !hasReplacement(&in, req.IdempotencyKey) {
		return nil, errors.New("missing revision, target or receipt")
	}
	sess, err := g.prepareSessionSend(&in)
	if err != nil {
		return nil, err
	}
	if !g.localThread(sess) || g.cfg.Sessions == nil {
		return nil, errors.New("revising history requires a local conversation")
	}
	if previous, err := g.promptLookup(&in, req.IdempotencyKey); err != nil || previous != nil {
		return previous, err
	}
	unlock := g.lockQueue(sess.Id)
	defer unlock()
	if err := g.canRevise(sess, &in); err != nil {
		return nil, err
	}
	return g.sendSessionPrompt(ctx, conn, &in, req.IdempotencyKey)
}

func hasReplacement(in *clefpb.SendPromptRequest, key string) bool {
	return in.ReplaceEventSeq > 0 && in.ReplaceBlockId != "" && in.ExpectedRevision != "" && key != ""
}

func (g *Gateway) canRevise(sess *clefpb.Session, in *clefpb.SendPromptRequest) error {
	if current := g.sessionSnapshot(sess.Id); current == nil || current.Goal.GetStatus() == "active" || current.Revision != in.ExpectedRevision {
		return historyChanged()
	}
	if in.WorkspaceMode == "" || in.WorkspaceMode == "coordinate" || in.HandoffConfirmed {
		return errors.New("choose a local conversation mode before editing history")
	}
	if in.WorkspaceMode == "write" && sess.WorktreeMode != "worktree" {
		return errors.New("editing files requires an existing independent workspace")
	}
	if g.orch != nil && len(g.orch.ListQueue(sess.Id)) != 0 {
		return errors.New("resolve pending follow-ups before editing history")
	}
	return nil
}

func replacementFor(in *clefpb.SendPromptRequest) *sessionlog.PromptReplacement {
	if in.ReplaceEventSeq == 0 {
		return nil
	}
	return &sessionlog.PromptReplacement{KeepResponses: in.KeepResponses, Seq: in.ReplaceEventSeq, BlockID: in.ReplaceBlockId, Revision: in.ExpectedRevision}
}

func (g *Gateway) checkRevisionTarget(sess *clefpb.Session, in *clefpb.SendPromptRequest) error {
	if in.ReplaceEventSeq == 0 {
		return nil
	}
	if sess.Revision != in.ExpectedRevision || in.ReplaceEventSeq > sess.LastSeq || g.cfg.Sessions == nil {
		return historyChanged()
	}
	events, _, err := g.cfg.Sessions.Page(sess.Id, in.ReplaceEventSeq+1, sess.Epoch, 1)
	if err != nil || len(events) != 1 {
		return historyChanged()
	}
	return g.verifyRevisionEvent(events[0], in)
}

func (g *Gateway) verifyRevisionEvent(ev sessionlog.EventEnvelope, in *clefpb.SendPromptRequest) error {
	if ev.Seq != in.ReplaceEventSeq || ev.Type != "chat.prompt" || ev.BlockID != in.ReplaceBlockId {
		return historyChanged()
	}
	if in.KeepResponses && !sameResponsePrompt(ev, in) {
		return historyChanged()
	}
	if source := ev.BranchSource(); source != nil && source.Receiver != "" && source.Receiver != g.receiver(in) {
		return errors.New("this message belongs to another runtime destination")
	}
	return nil
}

func (g *Gateway) publishReplacement(ev sessionlog.EventEnvelope) {
	sid := ev.SessionID
	if g.adapters != nil {
		g.adapters.DropSession(sid)
	}
	g.pruneCheckpointsAfterSeq(sid, ev.Seq-1, "")
	g.clearVerifiedChange(sid)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_REVERTED, sid, &clefpb.SessionRevertedPayload{SessionId: sid, RevertedSeq: ev.Seq - 1, ChatReverted: true, Epoch: ev.Epoch})
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, g.sessionSnapshot(sid))
}
