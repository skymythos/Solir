package clef

import (
	"sort"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/statefile"
)

func (s *OrchestrationStore) UpsertSubagent(act *clefpb.SubagentActivity) *clefpb.SubagentActivity {
	if act == nil || strings.TrimSpace(act.GetId()) == "" {
		return nil
	}
	s.mu.Lock()
	prev := s.subagents[strings.TrimSpace(act.GetId())]
	merged := mergeSubagentActivity(prev, act)
	s.subagents[merged.GetId()] = merged
	s.mu.Unlock()
	return proto.CloneOf(merged)
}

func mergeSubagentActivity(prev, next *clefpb.SubagentActivity) *clefpb.SubagentActivity {
	merged := proto.CloneOf(next)
	merged.Id = strings.TrimSpace(merged.GetId())
	now := time.Now().UTC()
	if prev != nil {
		preserveSubagentStrings(merged, prev)
		preserveSubagentMetrics(merged, prev, now.UnixMilli())
	}
	if merged.GetStartedAtUnixMs() <= 0 {
		merged.StartedAtUnixMs = now.UnixMilli()
	}
	if merged.GetDurationMs() <= 0 && isTerminalSubagentStatus(merged.GetStatus()) {
		merged.DurationMs = max(now.UnixMilli()-merged.GetStartedAtUnixMs(), 1)
	}
	if merged.GetUpdatedAt() == "" {
		merged.UpdatedAt = now.Format(time.RFC3339)
	}
	return merged
}

func preserveSubagentStrings(dst, prev *clefpb.SubagentActivity) {
	if dst.GetRunId() == "" {
		dst.RunId = prev.GetRunId()
		dst.Permission = prev.GetPermission()
	}
	if strings.TrimSpace(dst.GetParentSessionId()) == "" {
		dst.ParentSessionId = prev.GetParentSessionId()
	}
	if strings.TrimSpace(dst.GetChildSessionId()) == "" {
		dst.ChildSessionId = prev.GetChildSessionId()
	}
	if strings.TrimSpace(dst.GetRole()) == "" {
		dst.Role = prev.GetRole()
	}
	if strings.TrimSpace(dst.GetToolId()) == "" {
		dst.ToolId = prev.GetToolId()
	}
	if strings.TrimSpace(dst.GetModel()) == "" {
		dst.Model = prev.GetModel()
	}
	if strings.TrimSpace(dst.GetSummary()) == "" {
		dst.Summary = prev.GetSummary()
	}
	if strings.TrimSpace(dst.GetPrompt()) == "" {
		dst.Prompt = prev.GetPrompt()
	}
	if strings.TrimSpace(dst.GetOutput()) == "" {
		dst.Output = prev.GetOutput()
	}
}

func preserveSubagentMetrics(dst, prev *clefpb.SubagentActivity, nowMs int64) {
	if dst.GetStatus() == clefpb.SubagentStatus_SUBAGENT_STATUS_UNSPECIFIED {
		dst.Status = prev.GetStatus()
	}
	if dst.GetStartedAtUnixMs() <= 0 && prev.GetStartedAtUnixMs() > 0 {
		dst.StartedAtUnixMs = prev.GetStartedAtUnixMs()
	}
	if dst.GetDurationMs() <= 0 {
		if prev.GetDurationMs() > 0 {
			dst.DurationMs = prev.GetDurationMs()
		} else if isTerminalSubagentStatus(dst.GetStatus()) && dst.GetStartedAtUnixMs() > 0 {
			dst.DurationMs = max(nowMs-dst.GetStartedAtUnixMs(), 1)
		}
	}
	if dst.GetInputTokens() <= 0 {
		dst.InputTokens = prev.GetInputTokens()
	}
	if dst.GetOutputTokens() <= 0 {
		dst.OutputTokens = prev.GetOutputTokens()
	}
	dst.ToolCalls = mergeUniqueStrings(prev.GetToolCalls(), dst.GetToolCalls())
}

func isTerminalSubagentStatus(st clefpb.SubagentStatus) bool {
	return st == clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED ||
		st == clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED ||
		st == clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
}

func mergeUniqueStrings(prev, next []string) []string {
	if len(prev) == 0 && len(next) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(prev)+len(next))
	out := make([]string, 0, len(prev)+len(next))
	for _, list := range [][]string{prev, next} {
		for _, item := range list {
			trimmed := strings.TrimSpace(item)
			if trimmed == "" {
				continue
			}
			if _, ok := seen[trimmed]; ok {
				continue
			}
			seen[trimmed] = struct{}{}
			out = append(out, trimmed)
		}
	}
	return out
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
			if strings.TrimSpace(cloned.GetParentSessionId()) == "" {
				cloned.ParentSessionId = cleanParent
			}
			s.subagents[cloned.GetId()] = cloned
		}
	}
}
