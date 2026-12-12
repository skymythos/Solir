package clef

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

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
	prev := g.sessionArtifacts[sid]
	if slices.Contains(prev, p) {
		return
	}
	g.sessionArtifacts[sid] = append(prev, p)
}

func (g *Gateway) recordSessionMemoryUpdate(sessionID string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	g.runStateMu.Lock()
	g.sessionMemoryUpdated[sid] = true
	g.runStateMu.Unlock()
}

func (g *Gateway) snapshotSessionKnowledgeActivity(sessionID string) ([]string, bool) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return nil, false
	}
	g.runStateMu.RLock()
	arts := append([]string(nil), g.sessionArtifacts[sid]...)
	memUpdated := g.sessionMemoryUpdated[sid]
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
	for offset := range 1000 {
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
		if latest.Status == "failed" || latest.Error != "" {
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

func (g *Gateway) completeAsyncThreadInWave(projectID, parentSessionID, waveID string, summary threadCompletionSummary) {
	var drained []threadCompletionSummary
	var reason string

	g.asyncMu.Lock()
	wave := g.activeWaves[waveID]
	if wave == nil {
		g.asyncMu.Unlock()
		return
	}
	summary.WaveID = wave.WaveID
	wave.PendingThreadIDs = removeThreadID(wave.PendingThreadIDs, summary.ThreadID)
	wave.Completed = append(wave.Completed, summary)
	wave.UpdatedAt = time.Now().UTC().Format(time.RFC3339)

	reason = decideWaveDrainReason(wave, summary)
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

func (g *Gateway) enqueueOrSubmitCoordinatorWakeup(
	projectID, parentSessionID, waveID string,
	batch []threadCompletionSummary,
	reason string,
) {
	limit := g.coordWaveLimit()
	g.asyncMu.Lock()
	nextDepth := g.waveDepthByParent[parentSessionID] + 1
	if nextDepth > limit {
		g.asyncMu.Unlock()
		g.publishSystemNotice(
			parentSessionID,
			"coord-limit-"+waveID,
			fmt.Sprintf("Autonomous coordination paused after reaching the wave limit (%d). Send a message to continue.", limit),
			false,
		)
		g.savePersistedState()
		return
	}
	g.waveDepthByParent[parentSessionID] = nextDepth
	wakeup := persistedPendingWakeup{
		ParentSessionID: parentSessionID,
		ProjectID:       projectID,
		WaveID:          waveID,
		WaveDepth:       nextDepth,
		Reason:          reason,
		Summaries:       append([]threadCompletionSummary(nil), batch...),
		CreatedAt:       time.Now().UTC().Format(time.RFC3339),
	}
	g.pendingWakeups[parentSessionID] = append(g.pendingWakeups[parentSessionID], wakeup)
	g.asyncMu.Unlock()

	g.savePersistedState()
	g.asyncWG.Go(func() {
		g.submitCoordinatorWakeupTurn(projectID, parentSessionID, waveID)
	})
}

func (g *Gateway) popPendingWakeupForWave(parentSessionID, waveID string) (persistedPendingWakeup, bool) {
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	queue := g.pendingWakeups[parentSessionID]
	for idx, item := range queue {
		if item.WaveID != waveID {
			continue
		}
		queue = slices.Delete(queue, idx, idx+1)
		if len(queue) == 0 {
			delete(g.pendingWakeups, parentSessionID)
		} else {
			g.pendingWakeups[parentSessionID] = queue
		}
		return item, true
	}
	return persistedPendingWakeup{}, false
}

func formatWakeupCallbackPrompt(wakeup persistedPendingWakeup) (string, error) {
	raw, err := json.Marshal(wakeup.Summaries)
	if err != nil {
		return "", err
	}
	header := fmt.Sprintf("All dispatched parallel worktree threads (%d, wave %s, depth %d) have finished.", len(wakeup.Summaries), wakeup.WaveID, wakeup.WaveDepth)
	switch wakeup.Reason {
	case "failure":
		header = fmt.Sprintf("Fast failure escalation triggered in wave %s (depth %d, %d thread report(s)).", wakeup.WaveID, wakeup.WaveDepth, len(wakeup.Summaries))
	case wakePolicyEachDone:
		header = fmt.Sprintf("Thread completion update in wave %s (depth %d, %d report(s)).", wakeup.WaveID, wakeup.WaveDepth, len(wakeup.Summaries))
	}
	return fmt.Sprintf(
		"%s\n\nThis is an automatic completion notification wakeup from Solir. Report clearly to the user which thread(s) finished by formatting each as a clickable link [<title>](solir://thread/<thread_id>) alongside its final status (plus branch if present), a concise summary of key findings/diffs/artifacts/errors, and whether follow-up steps or merges are needed. Match the user's language (or the thread title/output language), and do not re-dispatch the same task unless follow-up work is needed:\n%s",
		header,
		string(raw),
	), nil
}

func (g *Gateway) submitCoordinatorWakeupTurn(projectID, parentSessionID, waveID string) {
	if g.baseCtx.Err() != nil {
		return
	}
	wakeup, ok := g.popPendingWakeupForWave(parentSessionID, waveID)
	if !ok || len(wakeup.Summaries) == 0 {
		return
	}
	g.savePersistedState()
	prompt, err := formatWakeupCallbackPrompt(wakeup)
	if err != nil {
		slog.Debug("format coordinator wakeup failed", "err", err)
		return
	}
	parent := g.sessionSnapshot(parentSessionID)
	pref := g.sessionRunPreference(parentSessionID)
	cli := pref.ToolID
	if cli == "" && parent != nil {
		cli = parent.GetToolId()
	}
	cli = fallbackStr(cli, "claude")
	var model, effort string
	if pref.ToolID == "" || strings.EqualFold(cli, pref.ToolID) {
		model = pref.Model
		effort = pref.Effort
	}
	runID := fmt.Sprintf("run-wave-%d", time.Now().UTC().UnixNano())
	sendReq := &clefpb.SendPromptRequest{
		SessionId: parentSessionID, ProjectId: projectID, ToolId: cli, Prompt: prompt, Model: model, Effort: effort,
	}
	if submitErr := g.cfg.Loop.Submit(g.baseCtx, parentSessionID, func(runCtx context.Context) error {
		return g.executeAgentTurnInternal(runCtx, nil, parentSessionID, runID, cli, prompt, sendReq, true)
	}); submitErr != nil {
		slog.Debug("submit coordinator wakeup ended", "sessionId", parentSessionID, "err", submitErr)
	}
}

func (g *Gateway) resetWaveBudgetAndCoalesceWakeups(sessionID, prompt string) string {
	if !isProjectMainChatSession(g.sessionSnapshot(sessionID)) {
		return prompt
	}
	g.asyncMu.Lock()
	hadDepth := g.waveDepthByParent[sessionID] > 0
	delete(g.waveDepthByParent, sessionID)
	queued := g.pendingWakeups[sessionID]
	delete(g.pendingWakeups, sessionID)
	g.asyncMu.Unlock()

	if !hadDepth && len(queued) == 0 {
		return prompt
	}
	g.savePersistedState()
	if len(queued) == 0 {
		return prompt
	}
	var all []threadCompletionSummary
	for _, w := range queued {
		all = append(all, w.Summaries...)
	}
	raw, err := json.Marshal(all)
	if err != nil {
		return prompt
	}
	return fmt.Sprintf("[Completed Background Threads Summary]\n%s\n\n%s", string(raw), prompt)
}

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
			Status:   "interrupted",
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

func (g *Gateway) publishSystemNotice(sessionID, idSuffix, text string, isError bool) {
	if strings.TrimSpace(sessionID) == "" || strings.TrimSpace(text) == "" {
		return
	}
	scrubbed := g.scrubber.ScrubString(text)
	blockID := "blk-notice-" + idSuffix
	payload := map[string]string{"role": "system", "content": scrubbed}
	if isError {
		payload["isError"] = "true"
	}
	if g.cfg.Sessions != nil {
		if _, _, err := g.cfg.Sessions.Append(sessionlog.AppendInput{
			SessionID: sessionID,
			Type:      "thread.notice",
			BlockID:   blockID,
			BlockKind: sessionlog.BlockNotice,
			Payload:   payload,
		}); err != nil {
			slog.Debug("append system notice failed", "sessionId", sessionID, "err", err)
		}
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, sessionID, &clefpb.StreamBlock{
		Id:        blockID,
		SessionId: sessionID,
		Role:      clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_SYSTEM,
		Kind:      clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE,
		Content:   scrubbed,
		Streaming: false,
		Meta:      &clefpb.StreamBlockMeta{IsError: isError},
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
}
