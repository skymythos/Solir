package orchestration

import (
	"errors"
	"slices"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

var ErrRepairAllowance = errors.New("automatic edit allowance exhausted")

func (s *Ledger) ReserveRepair(w Wake, slot Slot, latest *clefpb.TurnEvent, limits Limits) (int, error) {
	current := s.Wake(w.ParentSessionID, w.ID)
	if current == nil || !current.CanRepair(w.ProjectID, slot.ThreadID, slot.Key) {
		return 0, errors.New("repair no longer owns this result")
	}
	if latest.GetRunId() != slot.Key || latest.GetStatus() != sessionlog.RunDone {
		return 0, errors.New("repair source changed")
	}

	current.RepairLimit = min(current.RepairLimit, w.RepairLimit, limits.Repairs)
	if current.RepairsUsed != w.RepairsUsed || current.RepairsUsed >= current.RepairLimit {
		return 0, ErrRepairAllowance
	}
	if err := s.CheckCapacity(w.ProjectID, []Slot{slot}, limits.Concurrency); err != nil {
		return 0, err
	}
	current.RepairsUsed++
	current.Repair = &slot
	return current.RepairsUsed, nil
}

func (s *Ledger) CompleteRepair(w Wake, summary Summary) (string, error) {
	current := s.Wake(w.ParentSessionID, w.ID)
	if current == nil || current.Repair == nil || current.Repair.RunID != summary.RunID || current.Repair.ThreadID != summary.ThreadID {
		return "", errors.New("repair does not match reservation")
	}
	source := current.Repair.Key
	i := slices.IndexFunc(current.Summaries, func(x Summary) bool { return x.ThreadID == summary.ThreadID && x.RunID == source })
	if i < 0 {
		return "", errors.New("repair no longer matches the original thread")
	}
	if summary.NeedsInspection {
		current.Stage = WakeInspection
	}
	if summary.ExecutionUnknown() {
		current.Held = append(current.Held, *current.Repair)
	}
	current.Repair = nil
	current.Summaries[i] = summary
	return source, nil
}
