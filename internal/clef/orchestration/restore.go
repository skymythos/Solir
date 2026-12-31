package orchestration

import (
	"fmt"
	"maps"
	"slices"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"google.golang.org/protobuf/proto"
)

func (store *Store) Restore(s *Ledger, waves []Wave, wakeups []Wake, depths map[string]int) error {
	for _, w := range waves {
		if w.WaveID == "" || w.ParentSessionID == "" || s.ActiveWaves[w.WaveID] != nil {
			return fmt.Errorf("invalid persisted wave identity %q", w.WaveID)
		}
		s.ActiveWaves[w.WaveID] = w.Clone()
	}
	for _, w := range wakeups {
		if w.ID == "" {
			w.ID = store.NextID("wake")
		}
		if w.ParentSessionID == "" || s.Wake(w.ParentSessionID, w.ID) != nil {
			return fmt.Errorf("invalid persisted wake identity %q", w.ID)
		}
		s.Pending[w.ParentSessionID] = append(s.Pending[w.ParentSessionID], w.Clone())
	}
	maps.Copy(s.Depths, depths)
	return nil
}

func (store *Store) RecoverWaves(state *Ledger, recoverChild func(*Wake, Slot)) {
	for _, wave := range state.ActiveWaves {
		w := store.NewWake(wave, "recovered")
		for _, tid := range wave.PendingThreadIDs {
			wave.Slots = append(wave.Slots, Slot{ThreadID: tid})
		}
		for _, slot := range wave.Slots {
			recoverChild(&w, slot)
		}
		if len(w.Summaries) == 0 && len(w.Held) == 0 {
			continue
		}
		state.Pending[w.ParentSessionID] = append(state.Pending[w.ParentSessionID], w)
	}
	clear(state.ActiveWaves)
}

func (w *Wake) RecoverChild(slot Slot, child *clefpb.Session, receipt string) Summary {
	summary := Summary{ThreadID: slot.ThreadID, RunID: slot.RunID, WaveID: w.WaveID, Title: child.GetTitle(), CLI: child.GetToolId(), ExpectsChanges: slot.Write}

	switch receipt {
	case sessionlog.RunDone:
		summary.Status = receipt
		if slot.Write {
			summary.Status = Blocked
			summary.NeedsInspection = true
			summary.Error = "Review the recovered changes before verifying"
		}
	case sessionlog.RunFailed, sessionlog.RunStopped:
		summary.Status = receipt
		summary.Error = "Execution ended before coordination resumed"
	default:
		summary.Status = Interrupted
		summary.NeedsInspection = true
		summary.Error = "Execution outcome unknown after restart"
		w.Held = append(w.Held, slot)
	}
	if w.Repair != nil && *w.Repair == slot && slot.Key != "" && w.Source(slot.ThreadID) == slot.Key && receipt != Unknown && receipt != "" {
		summary.ReplacesRunID = slot.Key
	}
	prior := slices.IndexFunc(w.Summaries, func(x Summary) bool { return x.ThreadID == slot.ThreadID })
	if prior >= 0 {
		w.Summaries[prior] = summary
		return summary
	}
	w.Summaries = append(w.Summaries, summary)
	return summary
}

func (w *Wave) UnboundBatch() bool {
	return w.Approved && !w.DispatchClosed && w.ParentRunID == w.WaveID && w.ParentRevision != "" && len(w.PendingThreadIDs)+len(w.Completed) == 0 && len(w.Slots) > 0 && w.Starts == len(w.Slots) && !slices.ContainsFunc(w.Slots, func(slot Slot) bool {
		return slot.RunID != "" || slot.Key == ""
	})
}

func (w *Wave) unaccepted(parent *clefpb.Session, log *sessionlog.Store) bool {
	if parent.Id != w.ParentSessionID || parent.Revision != w.ParentRevision || parent.Epoch != w.Epoch {
		return false
	}
	status, err := log.RunReceipt(parent.Id, w.WaveID)
	return err == nil && status == ""
}

func (s *Store) RestoreUnaccepted(c *ActivityChanges, w *Wave, parent *clefpb.Session, log *sessionlog.Store) {
	if parent == nil || log == nil || w == nil || !w.UnboundBatch() || !w.unaccepted(parent, log) {
		return
	}
	var items []*clefpb.SubagentActivity
	for _, slot := range w.Slots {
		item := s.Proposal(slot.Key)
		if !w.unacceptedItem(item, slot) {
			return
		}
		if receipt, err := log.RunReceipt(parent.Id, item.Proposal.RequestRunId); err != nil || receipt != sessionlog.RunDone {
			return
		}
		items = append(items, item)
	}
	for _, item := range items {
		next := proto.CloneOf(item)
		next.RunId = item.Proposal.RequestRunId
		next.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING
		next.Summary = ""
		c.stage(item, next)
	}
}

func (w *Wave) unacceptedItem(item *clefpb.SubagentActivity, slot Slot) bool {
	p := item.GetProposal()
	if p == nil || item.RunId != w.WaveID || item.ParentSessionId != w.ParentSessionID || item.ChildSessionId != "" || item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED {
		return false
	}
	return p.Epoch == w.Epoch && p.ChildRunId == "" && p.RequestRunId != "" && p.TargetSessionId == slot.ThreadID && p.TargetRevision == slot.Revision && p.UseWorktree == slot.Write
}
