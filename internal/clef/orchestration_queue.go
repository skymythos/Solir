package clef

import (
	"errors"
	"fmt"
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
	src := s.queues[sid]
	out := make([]*clefpb.QueuedMessage, 0, len(src))
	for _, item := range src {
		out = append(out, proto.CloneOf(item))
	}
	return out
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
	for _, existing := range cur {
		if existing.GetId() == itemID {
			return nil, errors.New("duplicate queue item ID")
		}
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
	cur = append(cur, item)
	reindexQueue(cur)
	s.queues[sid] = cur
	return cloneQueuedList(cur), nil
}

func (s *OrchestrationStore) updateQueuedLocked(sid string, req *clefpb.SessionQueueUpsertRequest) ([]*clefpb.QueuedMessage, error) {
	itemID := strings.TrimSpace(req.GetItemId())
	prompt := strings.TrimSpace(req.GetPrompt())
	if itemID == "" || prompt == "" {
		return nil, errors.New("item_id and prompt are required")
	}
	cur := s.queues[sid]
	for _, item := range cur {
		if item.GetId() != itemID {
			continue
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
	return nil, fmt.Errorf("queued message %q not found", itemID)
}

func (s *OrchestrationStore) reorderQueuedLocked(sid string, orderedIDs []string) ([]*clefpb.QueuedMessage, error) {
	cur := s.queues[sid]
	if len(cur) == 0 {
		return nil, nil
	}
	byID := make(map[string]*clefpb.QueuedMessage, len(cur))
	for _, item := range cur {
		byID[item.GetId()] = item
	}
	next := make([]*clefpb.QueuedMessage, 0, len(cur))
	seen := make(map[string]bool, len(cur))
	for _, id := range orderedIDs {
		item, ok := byID[strings.TrimSpace(id)]
		if !ok || seen[item.GetId()] {
			continue
		}
		seen[item.GetId()] = true
		next = append(next, item)
	}
	for _, item := range cur {
		if !seen[item.GetId()] {
			next = append(next, item)
		}
	}
	reindexQueue(next)
	s.queues[sid] = next
	return cloneQueuedList(next), nil
}

func (s *OrchestrationStore) removeQueuedLocked(sid, itemID string) ([]*clefpb.QueuedMessage, error) {
	if itemID == "" {
		return nil, errors.New("item_id is required")
	}
	cur := s.queues[sid]
	next := make([]*clefpb.QueuedMessage, 0, len(cur))
	removed := false
	for _, item := range cur {
		if item.GetId() == itemID {
			removed = true
			continue
		}
		next = append(next, item)
	}
	if !removed {
		return nil, fmt.Errorf("queued message %q not found", itemID)
	}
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
