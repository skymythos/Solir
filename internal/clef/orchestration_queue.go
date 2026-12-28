package clef

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

func (s *OrchestrationStore) ListQueue(sessionID string) []*clefpb.QueuedMessage {
	sid := strings.TrimSpace(sessionID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneQueuedList(s.queues[sid])
}

func (s *OrchestrationStore) MutateQueue(req *clefpb.SessionQueueUpsertRequest) ([]*clefpb.QueuedMessage, error) {
	sid := strings.TrimSpace(req.GetSessionId())
	if sid == "" {
		return nil, errors.New("session_id is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch req.GetMutation() {
	case clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_ENQUEUE:
		return s.enqueueLocked(sid, req)
	case clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_UPDATE:
		return s.updateQueuedLocked(sid, req)
	case clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_REORDER:
		return s.reorderQueuedLocked(sid, req.GetOrderedIds())
	case clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_REMOVE:
		return s.removeQueuedLocked(sid, strings.TrimSpace(req.GetItemId()))
	case clefpb.QueueMutationKind_QUEUE_MUTATION_KIND_CLEAR:
		delete(s.queues, sid)
		return nil, nil
	default:
		return nil, errors.New("invalid queue mutation kind")
	}
}

func (s *OrchestrationStore) enqueueLocked(sid string, req *clefpb.SessionQueueUpsertRequest) ([]*clefpb.QueuedMessage, error) {
	prompt := strings.TrimSpace(req.GetPrompt())
	if prompt == "" {
		return nil, errors.New("prompt is required")
	}
	cur := s.queues[sid]
	if len(cur) >= maxQueuedMessagesPerSession {
		return nil, fmt.Errorf("session queue exceeds limit of %d messages", maxQueuedMessagesPerSession)
	}
	itemID := strings.TrimSpace(req.GetItemId())
	if itemID == "" {
		itemID = s.nextID("qm")
	}
	if findQueued(cur, itemID) != nil {
		return nil, errors.New("duplicate queue item ID")
	}
	item := &clefpb.QueuedMessage{
		Id:              itemID,
		FollowUp:        proto.CloneOf(req.FollowUp),
		SessionId:       sid,
		Prompt:          prompt,
		Model:           strings.TrimSpace(req.GetModel()),
		Effort:          strings.TrimSpace(req.GetEffort()),
		Attachments:     append([]string(nil), req.GetAttachments()...),
		AttachmentNames: append([]string(nil), req.AttachmentNames...),
		Position:        clampInt32(len(cur)),
		CreatedAt:       time.Now().UTC().Format(time.RFC3339),
	}
	s.queues[sid] = append(cur, item)
	return cloneQueuedList(s.queues[sid]), nil
}

func (s *OrchestrationStore) updateQueuedLocked(sid string, req *clefpb.SessionQueueUpsertRequest) ([]*clefpb.QueuedMessage, error) {
	itemID := strings.TrimSpace(req.GetItemId())
	prompt := strings.TrimSpace(req.GetPrompt())
	if itemID == "" || prompt == "" {
		return nil, errors.New("item_id and prompt are required")
	}
	cur := s.queues[sid]
	item := findQueued(cur, itemID)
	if item == nil {
		return nil, fmt.Errorf("queued message %q not found", itemID)
	}
	if item.Uncertain {
		return nil, errors.New("delivery unresolved")
	}
	item.Prompt = prompt
	if m := strings.TrimSpace(req.GetModel()); m != "" {
		item.Model = m
	}
	if e := strings.TrimSpace(req.GetEffort()); e != "" {
		item.Effort = e
	}
	return cloneQueuedList(cur), nil
}

func (s *OrchestrationStore) reorderQueuedLocked(sid string, orderedIDs []string) ([]*clefpb.QueuedMessage, error) {
	cur := s.queues[sid]
	if len(cur) == 0 {
		return nil, nil
	}
	priority := make(map[string]int, len(orderedIDs))
	for i, id := range orderedIDs {
		id = strings.TrimSpace(id)
		if priority[id] == 0 {
			priority[id] = len(orderedIDs) - i
		}
	}
	slices.SortStableFunc(cur, func(a, b *clefpb.QueuedMessage) int { return cmp.Compare(priority[b.Id], priority[a.Id]) })
	reindexQueue(cur)
	return cloneQueuedList(cur), nil
}

func (s *OrchestrationStore) removeQueuedLocked(sid, itemID string) ([]*clefpb.QueuedMessage, error) {
	if itemID == "" {
		return nil, errors.New("item_id is required")
	}
	cur := s.queues[sid]
	index := slices.IndexFunc(cur, func(item *clefpb.QueuedMessage) bool { return item.GetId() == itemID })
	if index < 0 {
		return nil, fmt.Errorf("queued message %q not found", itemID)
	}
	next := slices.Delete(cur, index, index+1)
	reindexQueue(next)
	if len(next) == 0 {
		delete(s.queues, sid)
		return nil, nil
	}
	s.queues[sid] = next
	return cloneQueuedList(next), nil
}

func reindexQueue(items []*clefpb.QueuedMessage) {
	for i, item := range items {
		item.Position = clampInt32(i)
	}
}

func cloneQueuedList(src []*clefpb.QueuedMessage) []*clefpb.QueuedMessage {
	out := make([]*clefpb.QueuedMessage, 0, len(src))
	for _, item := range src {
		out = append(out, proto.CloneOf(item))
	}
	return out
}

func (s *OrchestrationStore) ExportSessionQueues() map[string]statefile.Messages[*clefpb.QueuedMessage] {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.queues) == 0 {
		return nil
	}
	out := make(map[string]statefile.Messages[*clefpb.QueuedMessage], len(s.queues))
	for sid, items := range s.queues {
		if len(items) == 0 {
			continue
		}
		out[sid] = cloneQueuedList(items)
	}
	return out
}

func (s *OrchestrationStore) ImportSessionQueues(queues map[string]statefile.Messages[*clefpb.QueuedMessage]) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for sid, items := range queues {
		cleanSID := strings.TrimSpace(sid)
		if cleanSID == "" || len(items) == 0 {
			continue
		}
		cloned := cloneQueuedList(items)
		reindexQueue(cloned)
		s.queues[cleanSID] = cloned
	}
}
