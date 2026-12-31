package orchestration

import (
	"errors"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func FindQueued(items []*clefpb.QueuedMessage, id string) *clefpb.QueuedMessage {
	for _, item := range items {
		if item != nil && item.Id == id {
			return item
		}
	}
	return nil
}

func (s *Store) CompleteQueueItem(item *clefpb.QueuedMessage, after, next string) []*clefpb.QueuedMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	sid := item.SessionId
	queue := s.queues[sid]
	kept := queue[:0]
	for _, q := range queue {
		if q.Id == item.Id {
			continue
		}
		if after != "" && q.FollowUp.GetRunId() == after && !q.Uncertain {
			q.FollowUp.RunId = next
		}
		kept = append(kept, q)
	}
	reindexQueue(kept)
	s.queues[sid] = kept
	return cloneQueuedList(kept)
}

func (s *Store) SetSteerPending(item *clefpb.QueuedMessage, pending bool) ([]*clefpb.QueuedMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	queue := s.queues[item.SessionId]
	claimed := FindQueued(queue, item.Id)
	if claimed == nil {
		return nil, errors.New("follow-up no longer available")
	}
	claimed.Uncertain = pending
	return cloneQueuedList(queue), nil
}

func (s *Store) TransferQueued(sid string, item *clefpb.QueuedMessage, save func() error) ([]*clefpb.QueuedMessage, error) {
	s.mu.Lock()
	if len(s.queues[item.SessionId]) > 0 {
		s.mu.Unlock()
		return nil, errors.New("side chat already has pending messages")
	}
	prev := cloneQueuedList(s.queues[sid])
	retained, err := s.removeQueuedLocked(sid, item.Id)
	if err == nil {
		s.queues[item.SessionId] = []*clefpb.QueuedMessage{item}
	}
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	if err := save(); err != nil {
		s.mu.Lock()
		s.queues[sid] = prev
		delete(s.queues, item.SessionId)
		s.mu.Unlock()
		return nil, err
	}
	return retained, nil
}

func (s *Store) RestoreQueue(sid string, items []*clefpb.QueuedMessage) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.queues[sid] = cloneQueuedList(items)
}
