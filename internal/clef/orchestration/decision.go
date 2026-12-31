package orchestration

import (
	"errors"
	"maps"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

var (
	ErrGateMissing  = errors.New("unknown decision gate")
	ErrGateConflict = errors.New("decision gate changed")
)

func (s *Store) GateProject(gateID, projectID string) (string, error) {
	s.dagMu.RLock()
	defer s.dagMu.RUnlock()
	var match string
	for pid, dag := range s.dags {
		if dag.gates[gateID] == nil || projectID != "" && projectID != pid {
			continue
		}
		if match != "" {
			return "", errors.New("decision gate target requires a project")
		}
		match = pid
	}
	return match, nil
}

func nextGate(current, request *clefpb.DecisionGate) (*clefpb.DecisionGate, error) {
	switch {
	case current == nil && request.Resolved:
		return nil, ErrGateMissing
	case current == nil:
		return proto.CloneOf(request), nil
	case !request.Resolved && current.Title == request.Title && current.Prompt == request.Prompt:
		return current, nil
	case request.Resolved && !current.Resolved:
		next := proto.CloneOf(current)
		next.Resolved = true
		next.Approved = request.Approved
		next.ResolvedBy = request.ResolvedBy
		next.ResolvedAt = time.Now().UTC().Format(time.RFC3339)
		return next, nil
	case request.Resolved && current.Approved == request.Approved:
		return current, nil
	default:
		return nil, ErrGateConflict
	}
}

func (s *Store) RegisterGate(request *clefpb.DecisionGate, save func(*clefpb.DagSnapshot) error) (*clefpb.DecisionGate, *clefpb.DagSnapshot, error) {
	pid, gid := request.GetProjectId(), request.GetId()
	if pid == "" || gid == "" {
		return nil, nil, errors.New("project_id and gate_id are required")
	}
	s.dagMu.Lock()
	defer s.dagMu.Unlock()
	current := s.dags[pid]
	if current == nil {
		current = &projectDAGState{tasks: make(map[string]*clefpb.DagTask), gates: make(map[string]*clefpb.DecisionGate)}
	}
	gate, err := nextGate(current.gates[gid], request)
	if err != nil {
		return nil, nil, err
	}
	if gate == current.gates[gid] {
		return proto.CloneOf(gate), snapshotDAG(pid, current), nil
	}
	next := &projectDAGState{revision: current.revision + 1, tasks: maps.Clone(current.tasks), gates: maps.Clone(current.gates)}
	next.gates[gid] = gate
	if gate.Resolved && gate.Approved {
		s.refreshBlockedTasksLocked(next, gid)
	}
	snap := snapshotDAG(pid, next)
	if save != nil {
		if err := save(snap); err != nil {
			return nil, nil, err
		}
	}
	s.dags[pid] = next
	return proto.CloneOf(gate), snap, nil
}
