package orchestration

import (
	"cmp"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

const maxQueuedMessagesPerSession = 64

type projectDAGState struct {
	revision int64
	tasks    map[string]*clefpb.DagTask
	gates    map[string]*clefpb.DecisionGate
}

type Store struct {
	mu        sync.RWMutex
	seq       atomic.Int64
	queues    map[string][]*clefpb.QueuedMessage
	subagents map[string]*clefpb.SubagentActivity
	dagMu     sync.RWMutex
	dags      map[string]*projectDAGState
}

func New() *Store {
	return &Store{
		queues:    make(map[string][]*clefpb.QueuedMessage),
		subagents: make(map[string]*clefpb.SubagentActivity),
		dags:      make(map[string]*projectDAGState),
	}
}

func (s *Store) NextID(prefix string) string {
	return fmt.Sprintf("%s-%d-%d", prefix, time.Now().UTC().UnixNano(), s.seq.Add(1))
}

func (s *Store) DeleteProject(id string) {
	s.dagMu.Lock()
	defer s.dagMu.Unlock()
	delete(s.dags, id)
}

func (s *Store) DeleteSession(sid string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.queues, sid)
	for id, act := range s.subagents {
		if act.GetParentSessionId() == sid || act.GetChildSessionId() == sid {
			delete(s.subagents, id)
		}
	}
}

func (s *Store) ensureDAGLocked(projectID string) *projectDAGState {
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

func (s *Store) GetDAG(projectID string) *clefpb.DagSnapshot {
	pid := strings.TrimSpace(projectID)
	s.dagMu.RLock()
	defer s.dagMu.RUnlock()
	return snapshotDAG(pid, s.dags[pid])
}

func snapshotDAG(projectID string, dag *projectDAGState) *clefpb.DagSnapshot {
	if dag == nil {
		return &clefpb.DagSnapshot{ProjectId: projectID}
	}
	tasks := make([]*clefpb.DagTask, 0, len(dag.tasks))
	for _, t := range dag.tasks {
		tasks = append(tasks, proto.CloneOf(t))
	}
	sort.Slice(tasks, func(i, j int) bool { return tasks[i].GetId() < tasks[j].GetId() })
	gates := make([]*clefpb.DecisionGate, 0, len(dag.gates))
	for _, gate := range dag.gates {
		gates = append(gates, proto.CloneOf(gate))
	}
	sort.Slice(gates, func(i, j int) bool { return gates[i].GetId() < gates[j].GetId() })
	return &clefpb.DagSnapshot{
		ProjectId: projectID,
		Tasks:     tasks,
		Gates:     gates,
		Revision:  dag.revision,
	}
}

func (s *Store) DispatchTask(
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
		tid = s.NextID("dag")
	}
	nowStr := time.Now().UTC().Format(time.RFC3339)
	s.dagMu.Lock()
	defer s.dagMu.Unlock()
	dag := s.ensureDAGLocked(pid)
	refused, status, reason := evaluateDispatchGuardsLocked(dag, req, worktreeDrifted)
	task := &clefpb.DagTask{
		Id:              tid,
		ProjectId:       pid,
		Title:           cmp.Or(strings.TrimSpace(req.GetTitle()), tid),
		SessionId:       sessionID,
		ToolId:          cmp.Or(strings.TrimSpace(req.GetToolId()), "claude"),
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
		Task:          proto.CloneOf(task),
		Refused:       refused,
		RefusalReason: reason,
	}, snapshotDAG(pid, dag), nil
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

func (s *Store) refreshBlockedTasksLocked(dag *projectDAGState, gateID string) {
	for id, task := range dag.tasks {
		if task.GetGateId() != gateID {
			continue
		}
		if task.GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_BLOCKED &&
			task.GetStatus() != clefpb.DagTaskStatus_DAG_TASK_STATUS_WAITING_GATE {
			continue
		}
		if taskDependenciesReadyLocked(dag, task) {
			task = proto.CloneOf(task)
			dag.tasks[id] = task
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

func (s *Store) ExportDAGSnapshots() []*clefpb.DagSnapshot {
	s.dagMu.RLock()
	defer s.dagMu.RUnlock()
	pids := make([]string, 0, len(s.dags))
	for pid := range s.dags {
		pids = append(pids, pid)
	}
	sort.Strings(pids)
	out := make([]*clefpb.DagSnapshot, 0, len(pids))
	for _, pid := range pids {
		out = append(out, snapshotDAG(pid, s.dags[pid]))
	}
	return out
}

func (s *Store) ImportDAGSnapshots(snaps []*clefpb.DagSnapshot) {
	s.dagMu.Lock()
	defer s.dagMu.Unlock()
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
		cloned := proto.CloneOf(t)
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
		cloned := proto.CloneOf(gate)
		dag.gates[cloned.GetId()] = cloned
	}
}
