package orchestration

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

type Reservation struct {
	Project, Parent, Wave, Key string
}

func (s *Ledger) ActiveCount(project string) int {
	n := 0
	for _, w := range s.ActiveWaves {
		if w.ProjectID == project {
			n += len(w.Slots) + len(w.PendingThreadIDs)
		}
	}
	for _, q := range s.Pending {
		for _, w := range q {
			n += w.Occupied(project)
		}
	}
	return n
}

func (w Wake) Occupied(project string) int {
	if w.ProjectID != project {
		return 0
	}
	if w.Repair != nil {
		return len(w.Held) + 1
	}
	return len(w.Held)
}

func (w Wake) Holds(thread string) bool {
	return w.Repair != nil && w.Repair.ThreadID == thread || slices.ContainsFunc(w.Held, func(slot Slot) bool { return slot.ThreadID == thread })
}

func (s *Ledger) HasTarget(thread string) bool {
	if thread == "" {
		return false
	}
	for _, w := range s.ActiveWaves {
		if slices.Contains(w.PendingThreadIDs, thread) || slices.ContainsFunc(w.Slots, func(slot Slot) bool { return slot.ThreadID == thread }) {
			return true
		}
	}
	for _, q := range s.Pending {
		if slices.ContainsFunc(q, func(w Wake) bool { return w.Holds(thread) }) {
			return true
		}
	}
	return false
}

func (s *Ledger) CheckCapacity(project string, requested []Slot, limit int) error {
	active := s.ActiveCount(project)
	if len(requested) == 0 || active+len(requested) > limit {
		return fmt.Errorf("coordination wave concurrency limit reached (%d of %d slots in use)", active, limit)
	}
	seen := make(map[string]bool)
	for _, slot := range requested {
		if slot.ThreadID == "" {
			continue
		}
		if seen[slot.ThreadID] || s.HasTarget(slot.ThreadID) {
			return errors.New("thread already reserved for another assignment")
		}
		seen[slot.ThreadID] = true
	}
	return nil
}

func (s *Ledger) Slot(r Reservation) (*Wave, *Slot) {
	w := s.ActiveWaves[r.Wave]
	if w == nil || w.ParentSessionID != r.Parent || w.ProjectID != r.Project {
		return nil, nil
	}
	for i := range w.Slots {
		if w.Slots[i].Key == r.Key {
			return w, &w.Slots[i]
		}
	}
	return w, nil
}

func (w *Wave) OpenFor(parent, policy string) bool {
	if w.ParentSessionID != parent || w.Approved || w.Synchronous || w.DispatchClosed {
		return false
	}
	return policy == "" || NormalizeWakePolicy(policy) == w.WakePolicy
}

func (s *Ledger) CompatibleWave(parent, policy string) *Wave {
	var best *Wave
	for _, w := range s.ActiveWaves {
		if !w.OpenFor(parent, policy) || strings.HasPrefix(w.WaveID, "run-") {
			continue
		}
		if best == nil || w.UpdatedAt > best.UpdatedAt || (w.UpdatedAt == best.UpdatedAt && w.WaveID > best.WaveID) {
			best = w
		}
	}
	return best
}

func (slot *Slot) Owns(thread, run string) bool {
	return slot != nil && slot.RunID != "" && slot.RunID == run && slot.ThreadID == thread
}

func (s *Ledger) DispatchAllowed(project string, w *Wave, limits Limits) bool {
	if w == nil || w.ProjectID != project || s.ActiveCount(project) > limits.Concurrency {
		return false
	}
	if w.Starts > min(w.Limits.Concurrency, limits.Concurrency) {
		return false
	}
	if !w.Approved {
		return true
	}
	return w.Starts <= min(w.Limits.Starts, limits.Starts, w.Limits.Suggestions, limits.Suggestions)
}

func (w *Wave) ReserveDirect(slot Slot, limits Limits) error {
	if w.Approved || w.DispatchClosed || w.Starts >= min(w.Limits.Concurrency, limits.Concurrency) {
		return errors.New("coordination wave concurrency limit reached for this batch")
	}
	w.Starts++
	w.Slots = append(w.Slots, slot)
	w.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	return nil
}
