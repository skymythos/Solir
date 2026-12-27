package clef

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const waveIDAttempts = 1000

const (
	defaultMaxAutonomousWaves  = 5
	defaultMaxThreadsPerWave   = 6
	wakePolicyAllDone          = "all_done"
	wakePolicyFailureOrAllDone = "failure_or_all_done"
	wakePolicyEachDone         = "each_done"
)

type persistedCoordinationWave struct {
	WaveID           string                    `json:"waveId"`
	ProjectID        string                    `json:"projectId"`
	ParentSessionID  string                    `json:"parentSessionId"`
	WakePolicy       string                    `json:"wakePolicy"`
	WaveDepth        int                       `json:"waveDepth"`
	PendingThreadIDs []string                  `json:"pendingThreadIds"`
	Completed        []threadCompletionSummary `json:"completed,omitempty"`
	UpdatedAt        string                    `json:"updatedAt"`
}

type persistedPendingWakeup struct {
	ParentSessionID string                    `json:"parentSessionId"`
	ProjectID       string                    `json:"projectId"`
	WaveID          string                    `json:"waveId"`
	WaveDepth       int                       `json:"waveDepth"`
	Reason          string                    `json:"reason"`
	Summaries       []threadCompletionSummary `json:"summaries"`
	CreatedAt       string                    `json:"createdAt"`
}

func normalizeWakePolicy(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case wakePolicyEachDone:
		return wakePolicyEachDone
	case wakePolicyFailureOrAllDone:
		return wakePolicyFailureOrAllDone
	default:
		return wakePolicyAllDone
	}
}

func (g *Gateway) coordWaveLimit() int {
	if g.maxCoordWaves > 0 {
		return g.maxCoordWaves
	}
	return defaultMaxAutonomousWaves
}

func (g *Gateway) coordWaveThreadLimit() int {
	if g.maxThreadsPerWave > 0 {
		return g.maxThreadsPerWave
	}
	return defaultMaxThreadsPerWave
}

func (g *Gateway) recordSessionArtifact(sessionID, relPath string) {
	sid := strings.TrimSpace(sessionID)
	p := strings.TrimSpace(relPath)
	if sid == "" || p == "" {
		return
	}
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	activity := g.sessionActivity[sid]
	if slices.Contains(activity.artifacts, p) {
		return
	}
	activity.artifacts = append(activity.artifacts, p)
	g.sessionActivity[sid] = activity
}

func (g *Gateway) recordSessionMemoryUpdate(sessionID string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	g.runStateMu.Lock()
	activity := g.sessionActivity[sid]
	activity.memoryUpdated = true
	g.sessionActivity[sid] = activity
	g.runStateMu.Unlock()
}

func (g *Gateway) snapshotSessionKnowledgeActivity(sessionID string) ([]string, bool) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return nil, false
	}
	g.runStateMu.RLock()
	activity := g.sessionActivity[sid]
	arts := slices.Clone(activity.artifacts)
	memUpdated := activity.memoryUpdated
	g.runStateMu.RUnlock()
	return arts, memUpdated
}

func (g *Gateway) countActivePendingThreadsLocked(parentSessionID string) int {
	total := 0
	for _, w := range g.activeWaves {
		if w != nil && w.ParentSessionID == parentSessionID {
			total += len(w.PendingThreadIDs)
		}
	}
	return total
}

func (g *Gateway) findCompatibleActiveWaveLocked(parentSessionID, explicitPolicy string) *persistedCoordinationWave {
	var best *persistedCoordinationWave
	for _, w := range g.activeWaves {
		if w == nil || w.ParentSessionID != parentSessionID {
			continue
		}
		if explicitPolicy != "" && normalizeWakePolicy(explicitPolicy) != w.WakePolicy {
			continue
		}
		if best == nil || w.UpdatedAt > best.UpdatedAt || (w.UpdatedAt == best.UpdatedAt && w.WaveID > best.WaveID) {
			best = w
		}
	}
	return best
}

func (g *Gateway) nextUniqueWaveIDLocked() string {
	base := time.Now().UTC().UnixNano()
	for offset := range waveIDAttempts {
		candidate := fmt.Sprintf("wave-%d", base+int64(offset))
		if _, exists := g.activeWaves[candidate]; !exists {
			return candidate
		}
	}
	return fmt.Sprintf("wave-%d-x", base)
}

func (g *Gateway) validateWaveDispatchCapacity(parentSessionID, requestedWaveID, requestedPolicy string) error {
	limit := g.coordWaveThreadLimit()
	wid := strings.TrimSpace(requestedWaveID)
	explicitPolicy := strings.TrimSpace(requestedPolicy)

	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()

	if g.countActivePendingThreadsLocked(parentSessionID) >= limit {
		return fmt.Errorf("coordination wave concurrency limit (%d active threads) reached; wait for running threads to finish or stop existing threads", limit)
	}
	if wid == "" {
		return nil
	}
	wave := g.activeWaves[wid]
	if wave == nil {
		return nil
	}
	if wave.ParentSessionID != parentSessionID {
		return fmt.Errorf("wave %q belongs to another session", wid)
	}
	if explicitPolicy != "" && normalizeWakePolicy(explicitPolicy) != wave.WakePolicy {
		return fmt.Errorf("wave %q wake_policy is locked to %q", wid, wave.WakePolicy)
	}
	return nil
}

func (g *Gateway) registerAsyncThreadInWave(projectID, parentSessionID, threadID, requestedWaveID, requestedPolicy string) string {
	now := time.Now().UTC().Format(time.RFC3339)
	explicitPolicy := strings.TrimSpace(requestedPolicy)
	wid := strings.TrimSpace(requestedWaveID)

	g.asyncMu.Lock()
	var wave *persistedCoordinationWave
	if wid != "" {
		wave = g.activeWaves[wid]
	} else {
		wave = g.findCompatibleActiveWaveLocked(parentSessionID, explicitPolicy)
	}
	if wave == nil {
		if wid == "" {
			wid = g.nextUniqueWaveIDLocked()
		}
		wave = &persistedCoordinationWave{
			WaveID:           wid,
			ProjectID:        projectID,
			ParentSessionID:  parentSessionID,
			WakePolicy:       normalizeWakePolicy(explicitPolicy),
			WaveDepth:        g.waveDepthByParent[parentSessionID] + 1,
			PendingThreadIDs: []string{},
			Completed:        []threadCompletionSummary{},
			UpdatedAt:        now,
		}
		g.activeWaves[wid] = wave
	}
	if !slices.Contains(wave.PendingThreadIDs, threadID) {
		wave.PendingThreadIDs = append(wave.PendingThreadIDs, threadID)
	}
	wave.UpdatedAt = now
	waveID := wave.WaveID
	g.asyncMu.Unlock()

	g.savePersistedState()
	return waveID
}

func removeThreadID(ids []string, target string) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id != target {
			out = append(out, id)
		}
	}
	return out
}

func decideWaveDrainReason(wave *persistedCoordinationWave, latest threadCompletionSummary) string {
	switch wave.WakePolicy {
	case wakePolicyEachDone:
		return wakePolicyEachDone
	case wakePolicyFailureOrAllDone:
		if latest.Status == sessionlog.RunFailed || latest.Error != "" {
			return "failure"
		}
		if len(wave.PendingThreadIDs) == 0 && len(wave.Completed) > 0 {
			return wakePolicyAllDone
		}
		return ""
	default:
		if len(wave.PendingThreadIDs) == 0 && len(wave.Completed) > 0 {
			return wakePolicyAllDone
		}
		return ""
	}
}

func (g *Gateway) dispatchRun(parent string) string {
	if mode, _ := g.turnModes.Load(parent); mode != "coordinate" {
		return ""
	}
	g.runStateMu.RLock()
	defer g.runStateMu.RUnlock()
	return g.sessionActivity[parent].runID
}

func (g *Gateway) finishDispatch(parent, run string) {
	g.asyncMu.Lock()
	w := g.activeWaves[run]
	if w == nil || w.ParentSessionID != parent || len(w.PendingThreadIDs) != 0 || len(w.Completed) == 0 {
		g.asyncMu.Unlock()
		return
	}
	delete(g.activeWaves, run)
	g.asyncMu.Unlock()
	g.enqueueOrSubmitCoordinatorWakeup(w.ProjectID, parent, run, w.Completed, wakePolicyAllDone)
}

func (g *Gateway) completeAsyncThreadInWave(projectID, parentSessionID, waveID string, summary threadCompletionSummary) {
	var drained []threadCompletionSummary
	var reason string

	g.asyncMu.Lock()
	wave := g.activeWaves[waveID]
	if wave == nil || wave.ParentSessionID != parentSessionID || wave.ProjectID != projectID || !slices.Contains(wave.PendingThreadIDs, summary.ThreadID) {
		g.asyncMu.Unlock()
		return
	}
	summary.WaveID = wave.WaveID
	wave.PendingThreadIDs = removeThreadID(wave.PendingThreadIDs, summary.ThreadID)
	wave.Completed = append(wave.Completed, summary)
	wave.UpdatedAt = time.Now().UTC().Format(time.RFC3339)

	if g.dispatchRun(parentSessionID) != waveID {
		reason = decideWaveDrainReason(wave, summary)
	}
	if reason != "" {
		drained = append([]threadCompletionSummary(nil), wave.Completed...)
		wave.Completed = nil
	}
	if len(wave.PendingThreadIDs) == 0 && len(wave.Completed) == 0 {
		delete(g.activeWaves, waveID)
	}
	g.asyncMu.Unlock()

	g.savePersistedState()
	if len(drained) > 0 && parentSessionID != "" && g.baseCtx.Err() == nil {
		g.enqueueOrSubmitCoordinatorWakeup(projectID, parentSessionID, waveID, drained, reason)
	}
}

func (g *Gateway) startVerification(parent *clefpb.Session, wakeup persistedPendingWakeup) bool {
	parentSessionID, waveID := parent.GetId(), wakeup.WaveID
	v, err := g.verificationFor(parent, wakeup)
	if err == nil && v != nil {
		err = g.cfg.Loop.Submit(g.baseCtx, parentSessionID, func(ctx context.Context) error { return g.verifyDispatchedWave(ctx, v) })
	}
	if err != nil {
		g.publishSystemNotice(parentSessionID, "verify-"+waveID, "Verification stopped: "+err.Error(), true)
		return true
	}
	return v != nil
}
