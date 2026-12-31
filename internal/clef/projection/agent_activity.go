package projection

import (
	"cmp"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
)

func Plan(session string, ev adapters.CanonicalEvent, now time.Time) *clefpb.PlanGoalState {
	if strings.TrimSpace(ev.PlanObjective) == "" && len(ev.PlanSteps) == 0 {
		return nil
	}
	steps := make([]*clefpb.PlanStep, 0, len(ev.PlanSteps))
	for _, st := range ev.PlanSteps {
		steps = append(steps, &clefpb.PlanStep{
			Id:     st.ID,
			Title:  st.Title,
			Status: mapPlanStepStatusPB(st.Status),
		})
	}
	return &clefpb.PlanGoalState{
		SessionId: session,
		Objective: strings.TrimSpace(ev.PlanObjective),
		Steps:     steps,
		UpdatedAt: now.UTC().Format(time.RFC3339),
	}
}

func Subagent(session, tool, model string, ev adapters.CanonicalEvent, startedAtMs int64, now time.Time) *clefpb.SubagentActivity {
	sub := ev.Subagent
	status := mapSubagentStatusPB(sub.Status)
	nowMs := now.UnixMilli()
	durationMs := resolveSubagentDurationMs(sub.DurationMs, ev.DurationMs, startedAtMs, nowMs, status)
	promptText, outputText := resolveSubagentPromptAndOutput(sub, ev.Text, status)
	inTok, outTok := resolveSubagentTokens(sub, ev)

	return &clefpb.SubagentActivity{
		Id:              sub.ID,
		ParentSessionId: session,
		ChildSessionId:  strings.TrimSpace(sub.ChildSessionID),
		Role:            sub.Role,
		ToolId:          cmp.Or(strings.TrimSpace(sub.ToolID), tool),
		Model:           cmp.Or(strings.TrimSpace(sub.Model), model),
		Status:          status,
		Summary:         sub.Summary,
		UpdatedAt:       now.UTC().Format(time.RFC3339),
		Prompt:          promptText,
		Output:          outputText,
		StartedAtUnixMs: startedAtMs,
		DurationMs:      durationMs,
		InputTokens:     inTok,
		OutputTokens:    outTok,
		ToolCalls:       append([]string(nil), sub.ToolCalls...),
	}
}

func resolveSubagentDurationMs(subDur, evDur, startedAtMs, nowMs int64, status clefpb.SubagentStatus) int64 {
	if subDur > 0 {
		return subDur
	}
	if evDur > 0 {
		return evDur
	}
	if isTerminalSubagentStatus(status) && startedAtMs > 0 {
		return max(nowMs-startedAtMs, 1)
	}
	return 0
}

func resolveSubagentPromptAndOutput(sub *adapters.SubagentEvent, evText string, status clefpb.SubagentStatus) (string, string) {
	promptText := strings.TrimSpace(sub.Prompt)
	if promptText == "" && !isTerminalSubagentStatus(status) {
		promptText = strings.TrimSpace(sub.Summary)
	}
	outputText := strings.TrimSpace(sub.Output)
	if outputText == "" {
		outputText = strings.TrimSpace(evText)
	}
	if outputText == "" && isTerminalSubagentStatus(status) {
		outputText = strings.TrimSpace(sub.Summary)
	}
	return promptText, outputText
}

func resolveSubagentTokens(sub *adapters.SubagentEvent, ev adapters.CanonicalEvent) (int64, int64) {
	inTok := sub.InputTokens
	if inTok <= 0 {
		inTok = ev.InputTokens
	}
	outTok := sub.OutputTokens
	if outTok <= 0 {
		outTok = ev.OutputTokens
	}
	return inTok, outTok
}

func mapPlanStepStatusPB(raw string) clefpb.PlanStepStatus {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "completed", "done":
		return clefpb.PlanStepStatus_PLAN_STEP_STATUS_COMPLETED
	case "inprogress", "in_progress", "running":
		return clefpb.PlanStepStatus_PLAN_STEP_STATUS_IN_PROGRESS
	case "blocked", "failed":
		return clefpb.PlanStepStatus_PLAN_STEP_STATUS_BLOCKED
	default:
		return clefpb.PlanStepStatus_PLAN_STEP_STATUS_PENDING
	}
}

func mapSubagentStatusPB(raw string) clefpb.SubagentStatus {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "running", "in_progress", "inprogress":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING
	case "waiting_approval":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_WAITING_APPROVAL
	case "completed", "done":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED
	case "failed", "error":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED
	case "interrupted", "cancelled", "canceled":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	default:
		return clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING
	}
}

func mergeThreadOrigins(previous, incoming []string) []string {
	ids := slices.Clone(previous)
	for _, id := range incoming {
		if id != "" && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	return ids
}

func MergeSubagent(prev, next *clefpb.SubagentActivity, now time.Time) *clefpb.SubagentActivity {
	merged := proto.CloneOf(next)
	merged.Id = strings.TrimSpace(merged.GetId())
	if prev != nil && prev.ParentSessionId == next.ParentSessionId && prev.ChildSessionId == next.ChildSessionId && prev.Id == merged.Id {
		merged.RequestRunIds = mergeThreadOrigins(prev.RequestRunIds, next.RequestRunIds)
	}
	if prev != nil && (next.RunId == "" || next.RunId == prev.RunId) {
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
		merged.UpdatedAt = now.UTC().Format(time.RFC3339)
	}
	return merged
}

func preserveSubagentStrings(dst, prev *clefpb.SubagentActivity) {
	if dst.GetRunId() == "" {
		dst.RunId = prev.GetRunId()
	}
	if dst.GetPermission() == "" {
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
