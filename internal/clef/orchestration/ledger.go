package orchestration

import (
	"errors"
	"maps"
	"slices"
	"strings"
)

var ErrUnchanged = errors.New("coordination already current")

type Ledger struct {
	ActiveWaves map[string]*Wave
	Pending     map[string][]Wake
	Depths      map[string]int
	Policies    map[string]Override
}

type Slot struct {
	Key      string `json:"key"`
	ThreadID string `json:"threadId,omitempty"`
	RunID    string `json:"runId,omitempty"`
	Write    bool   `json:"write,omitempty"`
	Scope    string `json:"scope,omitempty"`
	Revision string `json:"revision,omitempty"`
}

func NewLedger() Ledger {
	return Ledger{
		ActiveWaves: make(map[string]*Wave),
		Pending:     make(map[string][]Wake),
		Depths:      make(map[string]int),
		Policies:    make(map[string]Override),
	}
}

func (w Wave) Clone() *Wave {
	w.Slots = slices.Clone(w.Slots)
	w.PendingThreadIDs = slices.Clone(w.PendingThreadIDs)
	w.Completed = slices.Clone(w.Completed)
	return &w
}

func (w Wake) Clone() Wake {
	w.Summaries = slices.Clone(w.Summaries)
	w.Held = slices.Clone(w.Held)
	if w.Repair != nil {
		slot := *w.Repair
		w.Repair = &slot
	}
	return w
}

func (g Ledger) Clone() Ledger {
	s := NewLedger()
	maps.Copy(s.Depths, g.Depths)
	maps.Copy(s.Policies, g.Policies)
	for id, w := range g.ActiveWaves {
		if w != nil {
			s.ActiveWaves[id] = w.Clone()
		}
	}
	for parent, queue := range g.Pending {
		for _, w := range queue {
			s.Pending[parent] = append(s.Pending[parent], w.Clone())
		}
	}
	return s
}

func (s Ledger) Persisted() ([]Wave, []Wake, map[string]int) {
	waves := make([]Wave, 0, len(s.ActiveWaves))
	for _, w := range s.ActiveWaves {
		waves = append(waves, *w)
	}
	slices.SortFunc(waves, func(a, b Wave) int {
		return strings.Compare(a.WaveID, b.WaveID)
	})
	var wakes []Wake
	for _, q := range s.Pending {
		wakes = append(wakes, q...)
	}
	slices.SortStableFunc(wakes, func(a, b Wake) int {
		return strings.Compare(a.ParentSessionID, b.ParentSessionID)
	})
	return waves, wakes, s.Depths
}
