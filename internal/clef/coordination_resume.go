package clef

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

func (g *Gateway) snapshotAsyncCoordinationState() ([]persistedCoordinationWave, []persistedPendingWakeup, map[string]int) {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()

	waves := make([]persistedCoordinationWave, 0, len(g.activeWaves))
	for _, w := range g.activeWaves {
		if w == nil {
			continue
		}
		cp := *w
		cp.PendingThreadIDs = append([]string(nil), w.PendingThreadIDs...)
		cp.Completed = append([]threadCompletionSummary(nil), w.Completed...)
		waves = append(waves, cp)
	}
	slices.SortFunc(waves, func(a, b persistedCoordinationWave) int {
		if c := strings.Compare(a.ParentSessionID, b.ParentSessionID); c != 0 {
			return c
		}
		return strings.Compare(a.WaveID, b.WaveID)
	})

	wakeups := make([]persistedPendingWakeup, 0)
	for _, list := range g.pendingWakeups {
		for _, item := range list {
			cp := item
			cp.Summaries = append([]threadCompletionSummary(nil), item.Summaries...)
			wakeups = append(wakeups, cp)
		}
	}
	slices.SortFunc(wakeups, func(a, b persistedPendingWakeup) int {
		if c := strings.Compare(a.ParentSessionID, b.ParentSessionID); c != 0 {
			return c
		}
		return strings.Compare(a.CreatedAt, b.CreatedAt)
	})

	depths := make(map[string]int, len(g.waveDepthByParent))
	maps.Copy(depths, g.waveDepthByParent)
	return waves, wakeups, depths
}

func (g *Gateway) restoreAsyncCoordinationState(
	waves []persistedCoordinationWave,
	wakeups []persistedPendingWakeup,
	depths map[string]int,
) {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	for _, w := range waves {
		if w.WaveID == "" || w.ParentSessionID == "" {
			continue
		}
		cp := w
		cp.PendingThreadIDs = append([]string(nil), w.PendingThreadIDs...)
		cp.Completed = append([]threadCompletionSummary(nil), w.Completed...)
		g.activeWaves[w.WaveID] = &cp
	}
	for _, wk := range wakeups {
		if wk.ParentSessionID == "" {
			continue
		}
		cp := wk
		cp.Summaries = append([]threadCompletionSummary(nil), wk.Summaries...)
		g.pendingWakeups[wk.ParentSessionID] = append(g.pendingWakeups[wk.ParentSessionID], cp)
	}
	maps.Copy(g.waveDepthByParent, depths)
}

func (g *Gateway) markInterruptedWaveThreads(wave persistedCoordinationWave) []threadCompletionSummary {
	out := append([]threadCompletionSummary(nil), wave.Completed...)
	for _, tid := range wave.PendingThreadIDs {
		g.setSessionRunStatus(tid, "interrupted")
		sess := g.sessionSnapshot(tid)
		title, branch := "", ""
		if sess != nil {
			title = sess.GetTitle()
			branch = sess.GetBranch()
		}
		out = append(out, threadCompletionSummary{
			ThreadID: tid,
			WaveID:   wave.WaveID,
			Title:    title,
			Branch:   branch,
			Status:   runInterrupted,
			Error:    "interrupted by daemon restart",
		})
	}
	return out
}

func (g *Gateway) reconcilePersistedWavesOnStartup() {
	g.asyncMu.Lock()
	if len(g.activeWaves) == 0 {
		g.asyncMu.Unlock()
		return
	}
	recovered := make([]persistedCoordinationWave, 0, len(g.activeWaves))
	for _, w := range g.activeWaves {
		if w != nil {
			recovered = append(recovered, *w)
		}
	}
	g.activeWaves = make(map[string]*persistedCoordinationWave)
	g.asyncMu.Unlock()

	now := time.Now().UTC().Format(time.RFC3339)
	for _, wave := range recovered {
		summaries := g.markInterruptedWaveThreads(wave)
		g.asyncMu.Lock()
		g.pendingWakeups[wave.ParentSessionID] = append(g.pendingWakeups[wave.ParentSessionID], persistedPendingWakeup{
			ParentSessionID: wave.ParentSessionID,
			ProjectID:       wave.ProjectID,
			WaveID:          wave.WaveID,
			WaveDepth:       wave.WaveDepth,
			Reason:          "recovered",
			Summaries:       summaries,
			CreatedAt:       now,
		})
		g.asyncMu.Unlock()
		g.publishSystemNotice(
			wave.ParentSessionID,
			"wave-recover-"+wave.WaveID,
			fmt.Sprintf("Recovered interrupted coordination wave %s (%d thread(s)) after daemon restart.", wave.WaveID, len(summaries)),
			false,
		)
	}
	g.savePersistedState()
}
