package clef

import (
	"context"
	"errors"
	"slices"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func (g *Gateway) opSelectResponse(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, nativeHostRequired("switching responses requires the local host")
	}
	var in clefpb.SelectResponseRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	sid := in.SessionId
	if g.cfg.Sessions == nil || !validResponseSelection(&in) {
		return nil, historyChanged()
	}
	unlock := g.lockQueue(sid)
	defer unlock()
	if _, busy := g.admissions.LoadOrStore(sid, struct{}{}); busy {
		return nil, historyChanged()
	}
	defer g.admissions.Delete(sid)
	sess, err := g.idleResponseSession(sid)
	if err != nil {
		return nil, err
	}
	ev, err := g.cfg.Sessions.SelectResponse(ctx, sessionlog.ResponseTarget{
		SessionID: sid, PromptReplacement: sessionlog.PromptReplacement{Revision: in.ExpectedRevision, Seq: in.EventSeq, BlockID: in.PromptId},
		Index: int(in.ResponseIndex), Receiver: g.receiver(&clefpb.SendPromptRequest{SessionId: sid, ToolId: sess.ToolId}),
	})
	if errors.Is(err, sessionlog.ErrHistoryChanged) {
		return nil, historyChanged()
	}
	if err != nil {
		return nil, err
	}
	g.publishReplacement(ev)
	return &clefpb.SelectResponseResult{Session: g.sessionSnapshot(sid), PromptId: ev.BlockID}, nil
}

func validResponseSelection(in *clefpb.SelectResponseRequest) bool {
	return isSingleSafeSegment(in.SessionId) && in.PromptId != "" && in.EventSeq > 0 && in.ExpectedRevision != ""
}

func (g *Gateway) idleResponseSession(sid string) (*clefpb.Session, error) {
	sess, err := g.activeSession(sid)
	if err != nil {
		return nil, err
	}
	if !g.localThread(sess) || g.turnInProgress(sid) || sess.Goal.GetStatus() == "active" {
		return nil, historyChanged()
	}
	if g.orch != nil && len(g.orch.ListQueue(sid)) > 0 {
		return nil, historyChanged()
	}
	return sess, nil
}

func sameResponsePrompt(ev sessionlog.EventEnvelope, in *clefpb.SendPromptRequest) bool {
	prompt := envelopeToStreamBlock(ev, in.ToolId)
	return prompt.Content != "" && strings.TrimSpace(prompt.Content) == in.Prompt && slices.Equal(prompt.Meta.GetAttachments(), in.Attachments) && slices.Equal(prompt.Meta.GetAttachmentNames(), in.AttachmentNames)
}
