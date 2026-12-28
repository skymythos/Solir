package clef

import (
	"context"
	"errors"
	"hash/crc32"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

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
	item := findQueued(g.orch.ListQueue(parent.Id), in.QueueItemId)
	if !matchesQueueItem(item, in) {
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

func matchesQueueItem(item *clefpb.QueuedMessage, in *clefpb.ForkSessionRequest) bool {
	return item != nil && !item.Uncertain && item.Prompt == in.QueuePrompt && item.FollowUp.GetRunId() == in.QueueRunId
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
	unlock := g.lockQueueTransfer(parent.Id, child.Id)
	defer unlock()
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
	s := g.orch
	s.mu.Lock()
	if len(s.queues[item.SessionId]) > 0 {
		s.mu.Unlock()
		return errors.New("side chat already has pending messages")
	}
	prev := cloneQueuedList(s.queues[sid])
	retained, err := s.removeQueuedLocked(sid, item.Id)
	if err == nil {
		s.queues[item.SessionId] = []*clefpb.QueuedMessage{item}
	}
	s.mu.Unlock()
	if err != nil {
		return err
	}
	if err := g.writePersistedState(); err != nil {
		s.mu.Lock()
		s.queues[sid] = prev
		delete(s.queues, item.SessionId)
		s.mu.Unlock()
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
