package orchestration

import (
	"errors"
	"slices"
	"time"
)

func (store *Store) Abandon(s *Ledger, r Reservation, running string, limit int) (string, error) {
	w, slot := s.Slot(r)
	if w == nil || slot == nil {
		return "", ErrUnchanged
	}
	w.Starts = max(0, w.Starts-1)
	w.Slots = slices.DeleteFunc(w.Slots, func(x Slot) bool { return x.Key == r.Key })
	if len(w.Slots) == 0 && (w.DispatchClosed || running != r.Wave) {
		return store.drainWave(s, w, WakePolicyAllDone, limit, true), nil
	}
	return "", nil
}

func (store *Store) CloseWave(s *Ledger, parent, run string, limit int) (string, error) {
	w := s.ActiveWaves[run]
	if w == nil || w.ParentSessionID != parent {
		return "", ErrUnchanged
	}
	w.DispatchClosed = true
	w.Slots = slices.DeleteFunc(w.Slots, func(x Slot) bool { return x.RunID == "" })
	if len(w.Slots) == 0 {
		return store.drainWave(s, w, WakePolicyAllDone, limit, true), nil
	}
	return "", nil
}

func (store *Store) Complete(s *Ledger, project, parent, id, running string, summary Summary, limit int) (string, bool, error) {
	w := s.ActiveWaves[id]
	if w == nil || w.ProjectID != project || w.ParentSessionID != parent {
		return "", false, ErrUnchanged
	}
	index := slices.IndexFunc(w.Slots, func(x Slot) bool {
		return x.Owns(summary.ThreadID, summary.RunID)
	})
	if index < 0 {
		return "", false, ErrUnchanged
	}
	if w.Slots[index].Write != summary.ExpectsChanges {
		return "", false, errors.New("thread delivery changed its reserved workspace mode")
	}
	w.Slots = slices.Delete(w.Slots, index, index+1)
	summary.WaveID = id
	w.Completed = append(w.Completed, summary)
	w.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	reason := w.completionReason(running, summary)
	notify := !w.Synchronous && !summary.NeedsInspection
	return store.drainWave(s, w, reason, limit, w.DispatchClosed || running != id), notify, nil
}

func (s *Ledger) Claim(parent, key string) (Wake, error) {
	w := s.Wake(parent, key)
	if w == nil || w.Stage == WakeClaimed {
		return Wake{}, ErrUnchanged
	}
	if w.Stage != WakeQueued {
		return w.Clone(), ErrUnchanged
	}
	w.Stage = WakeClaimed
	return w.Clone(), nil
}

func (s *Ledger) Settle(w Wake) error {
	current := s.Wake(w.ParentSessionID, w.ID)
	if current == nil {
		return ErrUnchanged
	}
	if current.Stage != w.Stage || current.Repair != nil || len(current.Held) != 0 {
		return errors.New("coordination result still requires reconciliation")
	}
	s.RemoveWake(w.ParentSessionID, w.ID)
	return nil
}

func (w *Wave) completionReason(running string, summary Summary) string {
	if summary.NeedsInspection {
		return WakeInspection
	}
	if w.DispatchClosed || running != w.WaveID {
		return DrainReason(w, summary)
	}
	return ""
}
