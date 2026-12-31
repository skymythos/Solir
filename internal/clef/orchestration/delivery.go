package orchestration

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

const (
	EmptyDelivery = "No file changes to review"
	Interrupted   = "interrupted"
	Blocked       = "blocked"
	Unknown       = "unknown"
)

func SubagentStatus(rawStatus string, execErr error) clefpb.SubagentStatus {
	if errors.Is(execErr, context.Canceled) {
		return clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	}
	switch strings.ToLower(strings.TrimSpace(rawStatus)) {
	case "stopped", Interrupted, Unknown:
		return clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	case "failed", "error", Blocked:
		return clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED
	case "done", "completed":
		return clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED
	default:
		if execErr != nil {
			return clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED
		}
		return clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	}
}

func DeliveryStatus(current *clefpb.TurnEvent, execErr error, expectChanges, complete, changed bool) (string, string, bool) {
	status := current.GetStatus()
	errStr := ""
	if status != sessionlog.RunDone && status != sessionlog.RunFailed && status != sessionlog.RunStopped {
		status = Unknown
		errStr = "Execution outcome not yet confirmed"
	}
	if execErr != nil {
		errStr = execErr.Error()
		if status != Unknown && status != sessionlog.RunStopped {
			status = sessionlog.RunFailed
		}
	}
	if expectChanges && status == sessionlog.RunDone {
		if !complete {
			return Blocked, "Could not read the worktree changes. Inspect the thread before continuing.", true
		}
		if !changed {
			return Blocked, EmptyDelivery, false
		}
	}
	return status, errStr, status == Unknown
}

func (s Summary) IsEmptyDelivery() bool {
	return s.ExpectsChanges && !s.NeedsInspection && s.Status == Blocked && s.Error == EmptyDelivery && len(s.ChangedFiles) == 0
}

func (s Summary) ExecutionUnknown() bool {
	return s.NeedsInspection && s.Status != Blocked
}

func (s *Store) StageRecovery(changes *ActivityChanges, w Wake, summary Summary, child *clefpb.Session, currentRun string) {
	before := s.Proposal(summary.ThreadID)
	previous := recoveredActivity(before, w, summary, child, currentRun)
	if previous == nil {
		return
	}
	if summary.ReplacesRunID != "" {
		if err := s.stageRepairSource(changes, w, summary, summary.ReplacesRunID); err != nil {
			return
		}
	}
	if sameDelivery(previous, summary) {
		return
	}
	next := proto.CloneOf(previous)
	next.NeedsInspection = summary.NeedsInspection
	next.ExpectsChanges = summary.ExpectsChanges
	next.EmptyDelivery = summary.IsEmptyDelivery()
	next.Status = SubagentStatus(summary.Status, nil)
	next.DeliveryError = summary.Error
	next.ChangedFiles = summary.ChangedFiles
	next.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if summary.Error != "" {
		next.Summary = summary.Error
	}
	if next.Status == clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED && next.ExpectsChanges && len(next.ChangedFiles) == 0 {
		next.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED
	}
	changes.stage(before, next)
}

func recoveredActivity(previous *clefpb.SubagentActivity, w Wake, summary Summary, child *clefpb.Session, currentRun string) *clefpb.SubagentActivity {
	if previous != nil {
		if previous.ParentSessionId != w.ParentSessionID || previous.Proposal != nil {
			return nil
		}
		if previous.RunId == summary.RunID {
			return previous
		}
		if summary.ReplacesRunID == "" || previous.RunId != summary.ReplacesRunID {
			return nil
		}
	}

	if child == nil || child.ProjectId != w.ProjectID || child.ParentSessionId != w.ParentSessionID || currentRun != summary.RunID {
		return nil
	}
	return &clefpb.SubagentActivity{Id: child.Id, ChildSessionId: child.Id, ParentSessionId: w.ParentSessionID, RunId: summary.RunID, ToolId: child.ToolId, Role: child.Title}
}

func sameDelivery(previous *clefpb.SubagentActivity, summary Summary) bool {
	return previous.EmptyDelivery == summary.IsEmptyDelivery() && previous.NeedsInspection == summary.NeedsInspection && previous.Status == SubagentStatus(summary.Status, nil) && previous.ExpectsChanges == summary.ExpectsChanges && previous.DeliveryError == summary.Error && slices.Equal(previous.ChangedFiles, summary.ChangedFiles)
}
