package clef

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const maxQueuedMessagesPerSession = 64

type projectDAGState struct {
	revision int64
	tasks    map[string]*clefpb.DagTask
	gates    map[string]*clefpb.DecisionGate
}

type OrchestrationStore struct {
	mu        sync.RWMutex
	seq       atomic.Int64
	queues    map[string][]*clefpb.QueuedMessage
	subagents map[string]*clefpb.SubagentActivity
	plans     map[string]*clefpb.PlanGoalState
	dags      map[string]*projectDAGState
}

func NewOrchestrationStore() *OrchestrationStore {
	return &OrchestrationStore{
		queues:    make(map[string][]*clefpb.QueuedMessage),
		subagents: make(map[string]*clefpb.SubagentActivity),
		plans:     make(map[string]*clefpb.PlanGoalState),
		dags:      make(map[string]*projectDAGState),
	}
}

func (s *OrchestrationStore) nextID(prefix string) string {
	return fmt.Sprintf("%s-%d-%d", prefix, time.Now().UTC().UnixNano(), s.seq.Add(1))
}

func (s *OrchestrationStore) ListQueue(sessionID string) []*clefpb.QueuedMessage {
	sid := strings.TrimSpace(sessionID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	src := s.queues[sid]
	out := make([]*clefpb.QueuedMessage, 0, len(src))
	for _, item := range src {
		out = append(out, proto.Clone(item).(*clefpb.QueuedMessage))
	}
	return out
}

func (s *OrchestrationStore) PopNextQueued(sessionID string) (*clefpb.QueuedMessage, bool) {
	sid := strings.TrimSpace(sessionID)
	s.mu.Lock()
	defer s.mu.Unlock()
	items := s.queues[sid]
	if len(items) == 0 {
		return nil, false
	}
	head := proto.Clone(items[0]).(*clefpb.QueuedMessage)
	rest := items[1:]
	reindexQueue(rest)
	if len(rest) == 0 {
		delete(s.queues, sid)
		return head, true
	}
	s.queues[sid] = rest
	return head, true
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
	item := &clefpb.QueuedMessage{
		Id:          itemID,
		SessionId:   sid,
		Prompt:      prompt,
		Model:       strings.TrimSpace(req.GetModel()),
		Effort:      strings.TrimSpace(req.GetEffort()),
		Attachments: append([]string(nil), req.GetAttachments()...),
		Position:    clampInt32(len(cur)),
		CreatedAt:   time.Now().UTC().Format(time.RFC3339),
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
		out = append(out, proto.Clone(item).(*clefpb.QueuedMessage))
	}
	return out
}

func (s *OrchestrationStore) UpsertSubagent(act *clefpb.SubagentActivity) *clefpb.SubagentActivity {
	if act == nil || strings.TrimSpace(act.GetId()) == "" {
		return nil
	}
	s.mu.Lock()
	prev := s.subagents[strings.TrimSpace(act.GetId())]
	merged := mergeSubagentActivity(prev, act)
	s.subagents[merged.GetId()] = merged
	s.mu.Unlock()
	return proto.Clone(merged).(*clefpb.SubagentActivity)
}

func mergeSubagentActivity(prev, next *clefpb.SubagentActivity) *clefpb.SubagentActivity {
	merged := proto.Clone(next).(*clefpb.SubagentActivity)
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

func (s *OrchestrationStore) DeleteSubagentsForSession(sessionID string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, act := range s.subagents {
		if act.GetParentSessionId() == sid || act.GetChildSessionId() == sid {
			delete(s.subagents, id)
		}
	}
}

func (s *OrchestrationStore) ListAllSubagents() []*clefpb.SubagentActivity {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*clefpb.SubagentActivity, 0, len(s.subagents))
	for _, act := range s.subagents {
		out = append(out, proto.Clone(act).(*clefpb.SubagentActivity))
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

func (s *OrchestrationStore) ExportSubagents() map[string][]*clefpb.SubagentActivity {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.subagents) == 0 {
		return nil
	}
	out := make(map[string][]*clefpb.SubagentActivity)
	for _, act := range s.subagents {
		if act == nil || strings.TrimSpace(act.GetId()) == "" {
			continue
		}
		pid := strings.TrimSpace(act.GetParentSessionId())
		out[pid] = append(out[pid], proto.Clone(act).(*clefpb.SubagentActivity))
	}
	for _, list := range out {
		sort.Slice(list, func(i, j int) bool {
			if list[i].GetStartedAtUnixMs() != list[j].GetStartedAtUnixMs() {
				return list[i].GetStartedAtUnixMs() < list[j].GetStartedAtUnixMs()
			}
			return list[i].GetId() < list[j].GetId()
		})
	}
	return out
}

func (s *OrchestrationStore) ImportSubagents(byParent map[string][]*clefpb.SubagentActivity) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for parentID, list := range byParent {
		cleanParent := strings.TrimSpace(parentID)
		for _, act := range list {
			if act == nil || strings.TrimSpace(act.GetId()) == "" {
				continue
			}
			cloned := proto.Clone(act).(*clefpb.SubagentActivity)
			cloned.Id = strings.TrimSpace(cloned.GetId())
			if strings.TrimSpace(cloned.GetParentSessionId()) == "" {
				cloned.ParentSessionId = cleanParent
			}
			s.subagents[cloned.GetId()] = cloned
		}
	}
}

func (s *OrchestrationStore) ListSubagents(parentSessionID string) []*clefpb.SubagentActivity {
	pid := strings.TrimSpace(parentSessionID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*clefpb.SubagentActivity, 0, len(s.subagents))
	for _, act := range s.subagents {
		if pid != "" && act.GetParentSessionId() != pid {
			continue
		}
		out = append(out, proto.Clone(act).(*clefpb.SubagentActivity))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].GetId() < out[j].GetId() })
	return out
}

func (s *OrchestrationStore) SetPlanGoal(state *clefpb.PlanGoalState) *clefpb.PlanGoalState {
	if state == nil || strings.TrimSpace(state.GetSessionId()) == "" {
		return nil
	}
	cloned := proto.Clone(state).(*clefpb.PlanGoalState)
	if cloned.GetUpdatedAt() == "" {
		cloned.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	s.mu.Lock()
	s.plans[cloned.GetSessionId()] = cloned
	s.mu.Unlock()
	return proto.Clone(cloned).(*clefpb.PlanGoalState)
}

func (s *OrchestrationStore) GetPlanGoal(sessionID string) *clefpb.PlanGoalState {
	s.mu.RLock()
	defer s.mu.RUnlock()
	p := s.plans[strings.TrimSpace(sessionID)]
	if p == nil {
		return nil
	}
	return proto.Clone(p).(*clefpb.PlanGoalState)
}

func (s *OrchestrationStore) ensureDAGLocked(projectID string) *projectDAGState {
	dag, ok := s.dags[projectID]
	if ok {
		return dag
	}
	dag = &projectDAGState{
		tasks: make(map[string]*clefpb.DagTask),
		gates: make(map[string]*clefpb.DecisionGate),
	}
	s.dags[projectID] = dag
	return dag
}

func (s *OrchestrationStore) GetDAG(projectID string) *clefpb.DagSnapshot {
	pid := strings.TrimSpace(projectID)
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.snapshotDAGLocked(pid)
}

func (s *OrchestrationStore) snapshotDAGLocked(projectID string) *clefpb.DagSnapshot {
	dag, ok := s.dags[projectID]
	if !ok {
		return &clefpb.DagSnapshot{ProjectId: projectID}
	}
	tasks := make([]*clefpb.DagTask, 0, len(dag.tasks))
	for _, t := range dag.tasks {
		tasks = append(tasks, proto.Clone(t).(*clefpb.DagTask))
	}
	sort.Slice(tasks, func(i, j int) bool { return tasks[i].GetId() < tasks[j].GetId() })
	gates := make([]*clefpb.DecisionGate, 0, len(dag.gates))
	for _, gate := range dag.gates {
		gates = append(gates, proto.Clone(gate).(*clefpb.DecisionGate))
	}
	sort.Slice(gates, func(i, j int) bool { return gates[i].GetId() < gates[j].GetId() })
	return &clefpb.DagSnapshot{
		ProjectId: projectID,
		Tasks:     tasks,
		Gates:     gates,
		Revision:  dag.revision,
	}
}

func (s *OrchestrationStore) RegisterGate(projectID, gateID, title, prompt string) (*clefpb.DecisionGate, *clefpb.DagSnapshot, error) {
	pid := strings.TrimSpace(projectID)
	gid := strings.TrimSpace(gateID)
	if pid == "" || gid == "" {
		return nil, nil, errors.New("project_id and gate_id are required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dag := s.ensureDAGLocked(pid)
	gate := &clefpb.DecisionGate{
		Id:        gid,
		ProjectId: pid,
		Title:     fallbackStr(title, gid),
		Prompt:    strings.TrimSpace(prompt),
		Resolved:  false,
		Approved:  false,
	}
	dag.gates[gid] = gate
	dag.revision++
	return proto.Clone(gate).(*clefpb.DecisionGate), s.snapshotDAGLocked(pid), nil
}

func (s *OrchestrationStore) ResolveGate(projectID, gateID string, approved bool, resolvedBy string) (*clefpb.DecisionGate, *clefpb.DagSnapshot, error) {
	pid := strings.TrimSpace(projectID)
	gid := strings.TrimSpace(gateID)
	if pid == "" || gid == "" {
		return nil, nil, errors.New("project_id and gate_id are required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dag := s.ensureDAGLocked(pid)
	gate, ok := dag.gates[gid]
	if !ok {
		gate = &clefpb.DecisionGate{Id: gid, ProjectId: pid, Title: gid}
		dag.gates[gid] = gate
	}
	gate.Resolved = true
	gate.Approved = approved
	gate.ResolvedBy = fallbackStr(resolvedBy, "local_host")
	gate.ResolvedAt = time.Now().UTC().Format(time.RFC3339)
	s.refreshBlockedTasksLocked(dag)
	dag.revision++
	return proto.Clone(gate).(*clefpb.DecisionGate), s.snapshotDAGLocked(pid), nil
}

func (s *OrchestrationStore) DispatchTask(
	req *clefpb.DagDispatchRequest,
	sessionID, baseCommit string,
	worktreeDrifted bool,
) (*clefpb.DagDispatchResponse, *clefpb.DagSnapshot, error) {
	pid := strings.TrimSpace(req.GetProjectId())
	if pid == "" {
		return nil, nil, errors.New("project_id is required")
	}
	tid := strings.TrimSpace(req.GetTaskId())
	if tid == "" {
		tid = s.nextID("dag")
	}
	nowStr := time.Now().UTC().Format(time.RFC3339)
	s.mu.Lock()
	defer s.mu.Unlock()
	dag := s.ensureDAGLocked(pid)
	refused, status, reason := evaluateDispatchGuardsLocked(dag, req, worktreeDrifted)
	task := &clefpb.DagTask{
		Id:              tid,
		ProjectId:       pid,
		Title:           fallbackStr(req.GetTitle(), tid),
		SessionId:       sessionID,
		ToolId:          fallbackStr(req.GetToolId(), "claude"),
		DependsOn:       append([]string(nil), req.GetDependsOn()...),
		GateId:          strings.TrimSpace(req.GetGateId()),
		Status:          status,
		WorktreeDrifted: worktreeDrifted,
		BaseCommit:      baseCommit,
		UpdatedAt:       nowStr,
		Prompt:          strings.TrimSpace(req.GetPrompt()),
		UseWorktree:     req.GetUseWorktree(),
	}
	dag.tasks[tid] = task
	dag.revision++
	return &clefpb.DagDispatchResponse{
		Task:          proto.Clone(task).(*clefpb.DagTask),
		Refused:       refused,
		RefusalReason: reason,
	}, s.snapshotDAGLocked(pid), nil
}

func evaluateDispatchGuardsLocked(
	dag *projectDAGState,
	req *clefpb.DagDispatchRequest,
	worktreeDrifted bool,
) (bool, clefpb.DagTaskStatus, string) {
	for _, depID := range req.GetDependsOn() {
		dep, ok := dag.tasks[strings.TrimSpace(depID)]
		if !ok || dep.GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_COMPLETED {
			return true, clefpb.DagTaskStatus_DAG_TASK_STATUS_BLOCKED, "dependency_incomplete:" + depID
		}
	}
	gateID := strings.TrimSpace(req.GetGateId())
	if gateID != "" {
		gate, ok := dag.gates[gateID]
		if !ok || !gate.GetResolved() || !gate.GetApproved() {
			return true, clefpb.DagTaskStatus_DAG_TASK_STATUS_WAITING_GATE, "decision_gate_unapproved:" + gateID
		}
	}
	if worktreeDrifted && !req.GetAllowStaleBase() {
		return true, clefpb.DagTaskStatus_DAG_TASK_STATUS_BLOCKED, "worktree_base_drifted"
	}
	return false, clefpb.DagTaskStatus_DAG_TASK_STATUS_RUNNING, ""
}

func (s *OrchestrationStore) CompleteTask(
	projectID, taskID string,
	exitCode int32,
	outputSHA256 string,
) (*clefpb.DagTask, *clefpb.DagSnapshot, error) {
	pid := strings.TrimSpace(projectID)
	tid := strings.TrimSpace(taskID)
	s.mu.Lock()
	defer s.mu.Unlock()
	dag, ok := s.dags[pid]
	if !ok {
		return nil, nil, fmt.Errorf("dag project %q not found", pid)
	}
	task, ok := dag.tasks[tid]
	if !ok {
		return nil, nil, fmt.Errorf("dag task %q not found", tid)
	}
	proven := exitCode == 0 && strings.TrimSpace(outputSHA256) != ""
	task.ExitProof = &clefpb.DurableExitProof{
		ExitCode:         exitCode,
		OutputSha256:     strings.TrimSpace(outputSHA256),
		FinishedAtUnixMs: time.Now().UTC().UnixMilli(),
		Proven:           proven,
	}
	task.Status = clefpb.DagTaskStatus_DAG_TASK_STATUS_FAILED
	if proven {
		task.Status = clefpb.DagTaskStatus_DAG_TASK_STATUS_COMPLETED
	}
	task.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	s.refreshBlockedTasksLocked(dag)
	dag.revision++
	return proto.Clone(task).(*clefpb.DagTask), s.snapshotDAGLocked(pid), nil
}

func (s *OrchestrationStore) refreshBlockedTasksLocked(dag *projectDAGState) {
	for _, task := range dag.tasks {
		if task.GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_BLOCKED &&
			task.GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_WAITING_GATE {
			continue
		}
		if taskDependenciesReadyLocked(dag, task) {
			task.Status = clefpb.DagTaskStatus_DAG_TASK_STATUS_READY
			task.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		}
	}
}

func taskDependenciesReadyLocked(dag *projectDAGState, task *clefpb.DagTask) bool {
	if task.GetWorktreeDrifted() {
		return false
	}
	for _, depID := range task.GetDependsOn() {
		dep, ok := dag.tasks[strings.TrimSpace(depID)]
		if !ok || dep.GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_COMPLETED {
			return false
		}
	}
	gateID := strings.TrimSpace(task.GetGateId())
	if gateID == "" {
		return true
	}
	gate, ok := dag.gates[gateID]
	return ok && gate.GetResolved() && gate.GetApproved()
}

func (s *OrchestrationStore) SetTaskSessionAndStatus(
	projectID, taskID, sessionID string,
	status clefpb.DagTaskStatus,
) (*clefpb.DagTask, *clefpb.DagSnapshot, error) {
	pid := strings.TrimSpace(projectID)
	tid := strings.TrimSpace(taskID)
	s.mu.Lock()
	defer s.mu.Unlock()
	dag, ok := s.dags[pid]
	if !ok {
		return nil, nil, fmt.Errorf("dag project %q not found", pid)
	}
	task, ok := dag.tasks[tid]
	if !ok {
		return nil, nil, fmt.Errorf("dag task %q not found", tid)
	}
	if cleanSID := strings.TrimSpace(sessionID); cleanSID != "" {
		task.SessionId = cleanSID
	}
	if status != clefpb.DagTaskStatus_DAG_TASK_STATUS_UNSPECIFIED {
		task.Status = status
	}
	task.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	dag.revision++
	return proto.Clone(task).(*clefpb.DagTask), s.snapshotDAGLocked(pid), nil
}

func (s *OrchestrationStore) ClaimReadyTasks(projectID string) ([]*clefpb.DagTask, *clefpb.DagSnapshot) {
	pid := strings.TrimSpace(projectID)
	s.mu.Lock()
	defer s.mu.Unlock()
	dag, ok := s.dags[pid]
	if !ok {
		return nil, nil
	}
	ids := make([]string, 0, len(dag.tasks))
	for id := range dag.tasks {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	nowStr := time.Now().UTC().Format(time.RFC3339)
	var claimed []*clefpb.DagTask
	for _, id := range ids {
		task := dag.tasks[id]
		if task.GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_READY || strings.TrimSpace(task.GetPrompt()) == "" {
			continue
		}
		task.Status = clefpb.DagTaskStatus_DAG_TASK_STATUS_RUNNING
		task.UpdatedAt = nowStr
		claimed = append(claimed, proto.Clone(task).(*clefpb.DagTask))
	}
	if len(claimed) == 0 {
		return nil, nil
	}
	dag.revision++
	return claimed, s.snapshotDAGLocked(pid)
}

func (s *OrchestrationStore) ExportDAGSnapshots() []*clefpb.DagSnapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	pids := make([]string, 0, len(s.dags))
	for pid := range s.dags {
		pids = append(pids, pid)
	}
	sort.Strings(pids)
	out := make([]*clefpb.DagSnapshot, 0, len(pids))
	for _, pid := range pids {
		out = append(out, s.snapshotDAGLocked(pid))
	}
	return out
}

func (s *OrchestrationStore) ImportDAGSnapshots(snaps []*clefpb.DagSnapshot) {
	s.mu.Lock()
	defer s.mu.Unlock()
	nowStr := time.Now().UTC().Format(time.RFC3339)
	for _, snap := range snaps {
		if snap == nil {
			continue
		}
		pid := strings.TrimSpace(snap.GetProjectId())
		if pid == "" {
			continue
		}
		dag := &projectDAGState{
			revision: snap.GetRevision(),
			tasks:    make(map[string]*clefpb.DagTask, len(snap.GetTasks())),
			gates:    make(map[string]*clefpb.DecisionGate, len(snap.GetGates())),
		}
		importDAGTasksLocked(dag, snap.GetTasks(), nowStr)
		importDAGGatesLocked(dag, snap.GetGates())
		s.dags[pid] = dag
	}
}

func importDAGTasksLocked(dag *projectDAGState, tasks []*clefpb.DagTask, nowStr string) {
	for _, t := range tasks {
		if t == nil || strings.TrimSpace(t.GetId()) == "" {
			continue
		}
		cloned := proto.Clone(t).(*clefpb.DagTask)
		if cloned.GetStatus() == clefpb.DagTaskStatus_DAG_TASK_STATUS_RUNNING {
			cloned.Status = clefpb.DagTaskStatus_DAG_TASK_STATUS_FAILED
			cloned.UpdatedAt = nowStr
		}
		dag.tasks[cloned.GetId()] = cloned
	}
}

func importDAGGatesLocked(dag *projectDAGState, gates []*clefpb.DecisionGate) {
	for _, gate := range gates {
		if gate == nil || strings.TrimSpace(gate.GetId()) == "" {
			continue
		}
		cloned := proto.Clone(gate).(*clefpb.DecisionGate)
		dag.gates[cloned.GetId()] = cloned
	}
}

func (s *OrchestrationStore) ExportSessionQueues() map[string][]*clefpb.QueuedMessage {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.queues) == 0 {
		return nil
	}
	out := make(map[string][]*clefpb.QueuedMessage, len(s.queues))
	for sid, items := range s.queues {
		if len(items) == 0 {
			continue
		}
		out[sid] = cloneQueuedList(items)
	}
	return out
}

func (s *OrchestrationStore) ImportSessionQueues(queues map[string][]*clefpb.QueuedMessage) {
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
