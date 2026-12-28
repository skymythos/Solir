package clef

import (
	"context"
	"errors"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

const (
	queueResume    = "resume"
	queueReconcile = "reconcile"
	queueRetry     = "retry"
	queueDismiss   = "dismiss"
)

func (g *Gateway) checkRecoveryRequest(in *clefpb.SessionQueueRecoverRequest) error {
	if !isSingleSafeSegment(in.SessionId) || !isSingleSafeSegment(in.ItemId) || g.orch == nil || g.cfg.Sessions == nil {
		return historyChanged()
	}
	switch in.Action {
	case queueResume, queueReconcile, queueRetry, queueDismiss:
		return nil
	default:
		return errors.New("invalid recovery action")
	}
}

func (g *Gateway) opSessionQueueRecover(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, nativeHostRequired("queue recovery requires a local user")
	}
	var in clefpb.SessionQueueRecoverRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	if err := g.checkRecoveryRequest(&in); err != nil {
		return nil, err
	}
	unlock := g.lockQueue(in.SessionId)
	defer unlock()
	sess, err := g.activeSession(in.SessionId)
	if err != nil {
		return nil, err
	}
	if !g.localThread(sess) || sess.Epoch != in.ExpectedEpoch {
		return nil, historyChanged()
	}
	item := findQueued(g.orch.ListQueue(sess.Id), in.ItemId)
	if item.GetSessionId() != sess.Id || item.Prompt != in.Prompt || item.FollowUp.GetRunId() != in.ExpectedRunId {
		return nil, historyChanged()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	status, err := g.recoverQueued(ctx, conn, item, in.Action)
	if err != nil {
		return nil, err
	}
	return &clefpb.SessionQueueRecoverResponse{Status: status, Items: g.orch.ListQueue(sess.Id)}, nil
}

func (g *Gateway) queueReceipt(item *clefpb.QueuedMessage) (bool, error) {
	sid := item.SessionId
	ev, ok := g.cfg.Sessions.RecordedEvent(sid, "queue-"+item.Id)
	if !ok {
		return false, nil
	}
	block := envelopeToStreamBlock(ev, item.FollowUp.GetToolId())
	if ev.SessionID != sid || block.Content != g.scrubber.ScrubString(item.Prompt) {
		return false, historyChanged()
	}
	switch ev.Type {
	case "chat.steer":
		if ev.BlockID != "blk-steer-"+item.Id || block.GetMeta().GetTurnId() != item.FollowUp.GetRunId() {
			return false, historyChanged()
		}
	case "chat.prompt":
		in := queuedPrompt(item)
		if _, err := g.prepareSessionSend(in); err != nil {
			return false, err
		}
		if _, err := g.promptLookup(in, "queue-"+item.Id); err != nil {
			return false, err
		}
	default:
		return false, historyChanged()
	}
	return true, nil
}

func (g *Gateway) recoverQueued(ctx context.Context, conn *peerConn, item *clefpb.QueuedMessage, action string) (string, error) {
	if action != queueResume && !item.Uncertain {
		return "", historyChanged()
	}
	recorded, err := g.queueReceipt(item)
	if err != nil {
		return "", err
	}
	if recorded || action == queueDismiss {
		_, err = g.mutateSessionQueue(&clefpb.SessionQueueUpsertRequest{SessionId: item.SessionId, Mutation: clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_REMOVE, ItemId: item.Id})
		if recorded {
			return "delivered", err
		}
		return "dismissed", err
	}
	if action == queueReconcile {
		return "unknown", nil
	}
	if action == queueResume && (item.Uncertain || item.Position != 0) {
		return "", historyChanged()
	}
	if g.turnInProgress(item.SessionId) {
		return "", historyChanged()
	}
	return "sent", g.sendQueueTurn(ctx, conn, item, "", true)
}
