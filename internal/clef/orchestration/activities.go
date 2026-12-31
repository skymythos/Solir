package orchestration

import (
	"errors"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
	"google.golang.org/protobuf/proto"
)

type ActivityChanges struct {
	run     string
	starts  []*clefpb.SubagentActivity
	updates map[string]activityUpdate
}

type activityUpdate struct {
	before, after *clefpb.SubagentActivity
}

func StartProposals(run string, items []*clefpb.SubagentActivity) *ActivityChanges {
	return &ActivityChanges{run: run, starts: items}
}

func (c *ActivityChanges) stage(before, after *clefpb.SubagentActivity) {
	if c.updates == nil {
		c.updates = make(map[string]activityUpdate)
	}
	c.updates[after.Id] = activityUpdate{before, after}
}

func (c *ActivityChanges) Publish(emit func(*clefpb.SubagentActivity)) {
	for _, update := range c.updates {
		emit(update.after)
	}
}

func (c *ActivityChanges) prepareStarts() error {
	for _, item := range c.starts {
		if c.run == "" || item.GetProposal() == nil || item.RunId == "" || item.RunId != item.Proposal.RequestRunId || item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING {
			return errors.New("suggestion changed before start")
		}
		if _, exists := c.updates[item.Id]; exists {
			return errors.New("duplicate suggestion")
		}
		next := proto.CloneOf(item)
		next.RunId = c.run
		next.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING
		next.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		c.stage(item, next)
	}
	return nil
}

func (s *Store) CommitActivities(c *ActivityChanges, snapshot map[string]statefile.Messages[*clefpb.SubagentActivity], save func() error) error {
	if c == nil {
		return save()
	}
	if err := c.prepareStarts(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, update := range c.updates {
		if !proto.Equal(s.subagents[id], update.before) {
			return errors.New("thread activity changed before commit")
		}
		if err := update.apply(snapshot); err != nil {
			return err
		}
	}
	if err := save(); err != nil {
		return err
	}
	for id, update := range c.updates {
		s.subagents[id] = proto.CloneOf(update.after)
	}
	return nil
}

func (u activityUpdate) apply(snapshot map[string]statefile.Messages[*clefpb.SubagentActivity]) error {
	parent := u.after.ParentSessionId
	if snapshot == nil || parent == "" || u.after.Id == "" {
		return errors.New("missing activity destination")
	}
	if u.before == nil {
		snapshot[parent] = append(snapshot[parent], u.after)
		return nil
	}
	if !replaceProposedItem(snapshot[parent], u.after) {
		return errors.New("activity absent from coordination snapshot")
	}
	return nil
}

func (s Summary) matchesActivity(parent string, activity *clefpb.SubagentActivity) bool {
	return activity != nil && activity.Id == s.ThreadID && activity.ChildSessionId == s.ThreadID &&
		activity.ParentSessionId == parent && activity.RunId == s.RunID && activity.Proposal == nil
}

func (s *Store) StageCompletion(c *ActivityChanges, parent string, summary Summary, activity *clefpb.SubagentActivity) error {
	if summary.RunID == "" || summary.ThreadID == "" || !summary.matchesActivity(parent, activity) {
		return errors.New("thread result is missing its activity")
	}
	previous := s.Proposal(summary.ThreadID)
	if !summary.matchesActivity(parent, previous) {
		return errors.New("thread activity has been replaced")
	}
	c.stage(previous, projection.MergeSubagent(previous, activity, time.Now().UTC()))
	return nil
}

func (s *Store) StageRepair(c *ActivityChanges, w Wake, source string, summary Summary, activity *clefpb.SubagentActivity) error {
	if err := s.StageCompletion(c, w.ParentSessionID, summary, activity); err != nil {
		return err
	}
	return s.stageRepairSource(c, w, summary, source)
}

func (s *Store) stageRepairSource(c *ActivityChanges, w Wake, summary Summary, source string) error {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, act := range s.subagents {
		if act.ParentSessionId != w.ParentSessionID || act.RunId != w.WaveID || act.ChildSessionId != summary.ThreadID || act.Proposal == nil {
			continue
		}
		if source == "" || act.Proposal.ChildRunId != source {
			return errors.New("repair source no longer matches approved work")
		}
		next := proto.CloneOf(act)
		next.Proposal.ChildRunId = summary.RunID
		c.stage(proto.CloneOf(act), next)
	}
	return nil
}
