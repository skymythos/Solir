package clef

import (
	"errors"
	"sort"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

func (s *OrchestrationStore) UpsertSubagent(act *clefpb.SubagentActivity) *clefpb.SubagentActivity {
	if act == nil || strings.TrimSpace(act.GetId()) == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.subagents[strings.TrimSpace(act.GetId())]
	if prev.GetProposal() != nil || act.GetProposal() != nil {
		return proto.CloneOf(prev)
	}
	merged := projection.MergeSubagent(prev, act, time.Now().UTC())
	s.subagents[merged.GetId()] = merged
	return proto.CloneOf(merged)
}

func (s *OrchestrationStore) ListAllSubagents() []*clefpb.SubagentActivity {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*clefpb.SubagentActivity, 0, len(s.subagents))
	for _, act := range s.subagents {
		out = append(out, proto.CloneOf(act))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].GetParentSessionId() != out[j].GetParentSessionId() {
			return out[i].GetParentSessionId() < out[j].GetParentSessionId()
		}
		if out[i].GetStartedAtUnixMs() != out[j].GetStartedAtUnixMs() {
			return out[i].GetStartedAtUnixMs() < out[j].GetStartedAtUnixMs()
		}
		return out[i].GetId() < out[j].GetId()
	})
	return out
}

func (s *OrchestrationStore) ExportSubagents() map[string]statefile.Messages[*clefpb.SubagentActivity] {
	all := s.ListAllSubagents()
	if len(all) == 0 {
		return nil
	}
	out := make(map[string]statefile.Messages[*clefpb.SubagentActivity])
	for _, act := range all {
		parent := act.GetParentSessionId()
		out[parent] = append(out[parent], act)
	}
	return out
}

func (s *OrchestrationStore) ImportSubagents(byParent map[string]statefile.Messages[*clefpb.SubagentActivity]) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for parentID, list := range byParent {
		cleanParent := strings.TrimSpace(parentID)
		for _, act := range list {
			if act == nil || strings.TrimSpace(act.GetId()) == "" {
				continue
			}
			cloned := proto.CloneOf(act)
			cloned.Id = strings.TrimSpace(cloned.GetId())
			recoverSubagent(cloned)
			if strings.TrimSpace(cloned.GetParentSessionId()) == "" {
				cloned.ParentSessionId = cleanParent
			}
			s.subagents[cloned.GetId()] = cloned
		}
	}
}

func recoverSubagent(item *clefpb.SubagentActivity) {
	if item.Proposal == nil {
		if item.ChildSessionId == "" || item.RunId == "" || item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING {
			return
		}
		item.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
		item.Summary = "Thread interrupted by restart. Check the result before continuing."
		return
	}
	switch {
	case item.Status == clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING:
		item.Summary = "Start interrupted by restart. Check existing threads before retrying."
	case item.Status == clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING && item.RunId == "":
		item.Summary = "Request interrupted before the suggestion was ready."
	default:
		return
	}
	item.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
}

func (s *OrchestrationStore) addProposal(act *clefpb.SubagentActivity) (*clefpb.SubagentActivity, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	count := 0
	for _, item := range s.subagents {
		if item.ParentSessionId == act.ParentSessionId && item.GetProposal().GetRequestRunId() == act.Proposal.RequestRunId {
			count++
		}
	}
	if count >= maxThreadProposals || s.subagents[act.Id] != nil {
		return nil, errors.New("suggestion limit reached for this request")
	}
	saved := projection.MergeSubagent(nil, act, time.Now().UTC())
	s.subagents[saved.Id] = saved
	return proto.CloneOf(saved), nil
}

func (s *OrchestrationStore) removeProposal(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.subagents, id)
}

func (s *OrchestrationStore) finishSuggestions(parent, run string, success bool) []*clefpb.SubagentActivity {
	s.mu.Lock()
	defer s.mu.Unlock()
	var results []*clefpb.SubagentActivity
	for _, item := range s.subagents {
		if item.ParentSessionId != parent || item.GetProposal().GetRequestRunId() != run || item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING || item.RunId != "" {
			continue
		}
		if success {
			item.RunId = run
		} else {
			item.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
			item.Summary = "Request interrupted before the suggestion was ready."
		}
		item.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		results = append(results, proto.CloneOf(item))
	}
	return results
}

func (s *OrchestrationStore) proposal(id string) *clefpb.SubagentActivity {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return proto.CloneOf(s.subagents[id])
}

func (s *OrchestrationStore) claimProposals(run string, items []*clefpb.SubagentActivity) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range items {
		if item.Proposal == nil || item.RunId == "" || item.RunId != item.Proposal.RequestRunId || item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING || !proto.Equal(s.subagents[item.Id], item) {
			return errors.New("suggestion changed before start")
		}
	}
	for _, item := range items {
		item.RunId = run
		item.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING
		item.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		s.subagents[item.Id] = proto.CloneOf(item)
	}
	return nil
}

func (s *OrchestrationStore) finishProposal(id, run, childID, childRunID string, err error) *clefpb.SubagentActivity {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.subagents[id]
	if item == nil || item.Proposal == nil || item.RunId != run || item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING {
		return nil
	}
	markProposalResult(item, childID, childRunID, err)
	return proto.CloneOf(item)
}

func (s *OrchestrationStore) proposalTargets(parent, run string) (map[string]bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]bool)
	for _, item := range s.subagents {
		if item.Proposal == nil || item.ParentSessionId != parent || item.RunId != run || item.Proposal.RequestRunId == run {
			continue
		}
		if item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED || item.ChildSessionId == "" {
			return nil, errors.New("not all approved threads started")
		}
		out[item.ChildSessionId] = item.Proposal.UseWorktree
	}
	return out, nil
}
