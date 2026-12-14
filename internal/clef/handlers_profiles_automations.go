package clef

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/automations"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func (g *Gateway) listProfilesSortedPB() []*clefpb.AgentProfile {
	g.stateMu.RLock()
	out := make([]*clefpb.AgentProfile, 0, len(g.profiles))
	for _, p := range g.profiles {
		if p != nil {
			out = append(out, proto.Clone(p).(*clefpb.AgentProfile))
		}
	}
	g.stateMu.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		li := strings.ToLower(out[i].GetName())
		lj := strings.ToLower(out[j].GetName())
		if li == lj {
			return out[i].GetId() < out[j].GetId()
		}
		return li < lj
	})
	return out
}

func (g *Gateway) listAutomationsSortedPB() []*clefpb.Automation {
	g.stateMu.RLock()
	out := make([]*clefpb.Automation, 0, len(g.automations))
	for _, a := range g.automations {
		if a != nil {
			out = append(out, proto.Clone(a).(*clefpb.Automation))
		}
	}
	g.stateMu.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		li := strings.ToLower(out[i].GetName())
		lj := strings.ToLower(out[j].GetName())
		if li == lj {
			return out[i].GetId() < out[j].GetId()
		}
		return li < lj
	})
	return out
}

func (g *Gateway) publishProfilesSync() {
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_PROFILES_UPDATED,
		"",
		&clefpb.ListProfilesResponse{Profiles: g.listProfilesSortedPB()},
	)
}

func (g *Gateway) publishAutomationsSync() {
	g.publishSync(
		clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE,
		clefpb.SyncDeltaOp_SYNC_DELTA_OP_AUTOMATIONS_UPDATED,
		"",
		&clefpb.ListAutomationsResponse{Automations: g.listAutomationsSortedPB()},
	)
}

func (g *Gateway) upsertAgentProfileInternal(in *clefpb.AgentProfile) (*clefpb.AgentProfile, error) {
	if in == nil {
		return nil, fmt.Errorf("agent profile is required")
	}
	name := strings.TrimSpace(in.GetName())
	if name == "" {
		return nil, fmt.Errorf("agent profile name is required")
	}
	id := strings.TrimSpace(in.GetId())
	if id == "" {
		id = fmt.Sprintf("profile-%d", time.Now().UTC().UnixNano())
	}
	next := &clefpb.AgentProfile{
		Id:             id,
		Name:           name,
		Role:           strings.TrimSpace(in.GetRole()),
		Description:    strings.TrimSpace(in.GetDescription()),
		DefaultToolId:  fallbackStr(in.GetDefaultToolId(), "claude"),
		SystemPrompt:   strings.TrimSpace(in.GetSystemPrompt()),
		CompletedCount: in.GetCompletedCount(),
	}

	g.stateMu.Lock()
	if existing := g.profiles[id]; existing != nil && existing.GetCompletedCount() > next.CompletedCount {
		next.CompletedCount = existing.GetCompletedCount()
	}
	g.profiles[id] = next
	g.profilesInitialized = true
	g.stateMu.Unlock()

	g.savePersistedState()
	g.publishProfilesSync()
	return proto.Clone(next).(*clefpb.AgentProfile), nil
}

func (g *Gateway) deleteAgentProfileInternal(profileID string) (bool, error) {
	id := strings.TrimSpace(profileID)
	if id == "" {
		return false, fmt.Errorf("profile_id is required")
	}
	g.stateMu.Lock()
	_, exists := g.profiles[id]
	if exists {
		delete(g.profiles, id)
		g.profilesInitialized = true
	}
	g.stateMu.Unlock()

	if !exists {
		return false, nil
	}
	g.savePersistedState()
	g.publishProfilesSync()
	return true, nil
}

func (g *Gateway) upsertAutomationInternal(in *clefpb.Automation) (*clefpb.Automation, error) {
	if in == nil {
		return nil, fmt.Errorf("automation is required")
	}
	name := strings.TrimSpace(in.GetName())
	if name == "" {
		return nil, fmt.Errorf("automation name is required")
	}
	prompt := strings.TrimSpace(in.GetPrompt())
	if prompt == "" {
		return nil, fmt.Errorf("automation prompt is required")
	}
	triggerKind := strings.ToLower(fallbackStr(in.GetTriggerKind(), "manual"))
	schedule := fallbackStr(in.GetSchedule(), "manual")
	if err := validateAutomationSchedule(triggerKind, schedule); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(in.GetId())
	if id == "" {
		id = fmt.Sprintf("auto-%d", time.Now().UTC().UnixNano())
	}
	projectID := strings.TrimSpace(in.GetProjectId())

	g.stateMu.Lock()
	if projectID != "" && g.projectsMeta[projectID] == nil {
		g.stateMu.Unlock()
		return nil, fmt.Errorf("project %q not found", projectID)
	}
	lastRunAt := strings.TrimSpace(in.GetLastRunAt())
	if existing := g.automations[id]; existing != nil && lastRunAt == "" {
		lastRunAt = existing.GetLastRunAt()
	}
	maxConc := in.GetMaxConcurrency()
	if maxConc <= 0 {
		maxConc = 1
	}
	wakeSettle := in.GetWakeSettleSec()
	if wakeSettle < 0 {
		wakeSettle = 0
	}
	next := &clefpb.Automation{
		Id:             id,
		Name:           name,
		ProjectId:      projectID,
		ToolId:         fallbackStr(in.GetToolId(), "claude"),
		Prompt:         prompt,
		Schedule:       schedule,
		Enabled:        in.GetEnabled(),
		LastRunAt:      lastRunAt,
		TriggerKind:    triggerKind,
		PrecheckCmd:    strings.TrimSpace(in.GetPrecheckCmd()),
		MaxConcurrency: maxConc,
		WakeSettleSec:  wakeSettle,
		TriggerFilter:  strings.TrimSpace(in.GetTriggerFilter()),
	}
	g.automations[id] = next
	g.stateMu.Unlock()

	g.savePersistedState()
	g.publishAutomationsSync()
	return proto.Clone(next).(*clefpb.Automation), nil
}

func validateAutomationSchedule(triggerKind, schedule string) error {
	switch triggerKind {
	case "cron":
		if err := automations.ValidateCron(schedule); err != nil {
			return fmt.Errorf("invalid cron schedule: %w", err)
		}
	case "one_shot":
		if _, err := time.Parse(time.RFC3339, schedule); err != nil {
			return fmt.Errorf("invalid one_shot schedule: %w", err)
		}
	}
	return nil
}

func (g *Gateway) deleteAutomationInternal(automationID string) (bool, error) {
	id := strings.TrimSpace(automationID)
	if id == "" {
		return false, fmt.Errorf("automation_id is required")
	}
	g.stateMu.Lock()
	_, exists := g.automations[id]
	if exists {
		delete(g.automations, id)
	}
	g.stateMu.Unlock()

	if !exists {
		return false, nil
	}
	g.savePersistedState()
	g.publishAutomationsSync()
	return true, nil
}

func (g *Gateway) runAutomationInternal(ctx context.Context, automationID string) (*clefpb.TurnEvent, error) {
	return g.runAutomationWithTrigger(ctx, automationID, "manual", true)
}

func (g *Gateway) runAutomationWithTrigger(
	ctx context.Context,
	automationID, triggerKind string,
	forceManual bool,
) (*clefpb.TurnEvent, error) {
	id := strings.TrimSpace(automationID)
	if id == "" {
		return nil, fmt.Errorf("automation_id is required")
	}
	auto := g.automationSnapshot(id)
	if auto == nil {
		return nil, fmt.Errorf("automation %q not found", id)
	}

	now := g.schedulerNow()
	runID := fmt.Sprintf("run-%d", now.UTC().UnixNano())
	effectiveTrigger := fallbackStr(triggerKind, fallbackStr(auto.GetTriggerKind(), "manual"))
	var runRec *clefpb.AutomationRunRecord
	if g.autoScheduler != nil {
		allowed, rec := g.autoScheduler.EvaluateRunGate(ctx, automations.PrecheckRequest{
			RunID:          runID,
			AutomationID:   id,
			TriggerKind:    effectiveTrigger,
			WorkDir:        g.resolveProjectDir(auto.GetProjectId()),
			PrecheckCmd:    auto.GetPrecheckCmd(),
			MaxConcurrency: int(auto.GetMaxConcurrency()),
			WakeSettleSec:  int(auto.GetWakeSettleSec()),
			ForceManual:    forceManual,
			Now:            now,
		})
		runRec = rec
		if !allowed {
			g.publishAutomationRunSync(runRec)
			return &clefpb.TurnEvent{RunId: runID}, nil
		}
	}

	toolID := fallbackStr(auto.GetToolId(), "claude")
	sess, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title:     "[Auto] " + auto.GetName(),
		ProjectId: auto.GetProjectId(),
		ToolId:    toolID,
	})
	if err != nil {
		g.finalizeAutomationRun(id, "", runRec, err)
		return nil, err
	}

	if g.autoScheduler != nil && runRec != nil {
		runRec.SessionId = sess.GetId()
		g.autoScheduler.RecordRun(runRec)
		g.publishAutomationRunSync(runRec)
	}

	disableOneShot := !forceManual && strings.EqualFold(auto.GetTriggerKind(), "one_shot")
	g.markAutomationRunDispatched(id, now.UTC().Format(time.RFC3339), disableOneShot)

	g.recordDispatchedUserPrompt(sess.GetId(), runID, toolID, auto.GetPrompt())
	sendReq := &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ProjectId: auto.GetProjectId(),
		ToolId:    toolID,
		Prompt:    auto.GetPrompt(),
	}
	g.setSessionRunStatus(sess.GetId(), "running")
	var recCopy *clefpb.AutomationRunRecord
	if runRec != nil {
		recCopy = proto.Clone(runRec).(*clefpb.AutomationRunRecord)
	}
	g.asyncWG.Go(func() {
		var submitErr error
		defer func() {
			g.finalizeAutomationRun(id, sess.GetId(), recCopy, submitErr)
		}()
		runCtx := g.baseCtx
		submitErr = g.cfg.Loop.Submit(runCtx, sess.GetId(), func(turnCtx context.Context) error {
			return g.executeAgentTurn(turnCtx, nil, sess.GetId(), runID, toolID, auto.GetPrompt(), sendReq)
		})
		if submitErr != nil {
			slog.Debug("automation run submit ended", "automationId", id, "sessionId", sess.GetId(), "err", submitErr)
		}
	})

	return &clefpb.TurnEvent{SessionId: sess.GetId(), RunId: runID}, nil
}

func (g *Gateway) automationSnapshot(id string) *clefpb.Automation {
	g.stateMu.RLock()
	orig := g.automations[id]
	var auto *clefpb.Automation
	if orig != nil {
		auto = proto.Clone(orig).(*clefpb.Automation)
	}
	g.stateMu.RUnlock()
	return auto
}

func (g *Gateway) markAutomationRunDispatched(id, nowStr string, disableOneShot bool) {
	g.stateMu.Lock()
	if cur := g.automations[id]; cur != nil {
		updated := proto.Clone(cur).(*clefpb.Automation)
		updated.LastRunAt = nowStr
		if disableOneShot {
			updated.Enabled = false
		}
		g.automations[id] = updated
	}
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishAutomationsSync()
}

func (g *Gateway) finalizeAutomationRun(
	automationID, sessionID string,
	runRec *clefpb.AutomationRunRecord,
	runErr error,
) {
	if g.autoScheduler == nil {
		return
	}
	if runRec != nil {
		finished := proto.Clone(runRec).(*clefpb.AutomationRunRecord)
		if sessionID != "" {
			finished.SessionId = sessionID
		}
		finished.FinishedAt = g.schedulerNow().UTC().Format(time.RFC3339)
		finished.Status = "completed"
		if runErr != nil {
			finished.Status = automations.StatusFailed
		}
		g.autoScheduler.RecordRun(finished)
		g.publishAutomationRunSync(finished)
	}
	g.autoScheduler.ReleaseSlot(automationID)
}

func (g *Gateway) schedulerNow() time.Time {
	g.schedMu.Lock()
	fn := g.schedNow
	g.schedMu.Unlock()
	if fn != nil {
		return fn()
	}
	return time.Now()
}

func (g *Gateway) NotifySystemWake() {
	if g.autoScheduler == nil {
		return
	}
	g.autoScheduler.NotifyWake(g.schedulerNow(), 0)
}

func (g *Gateway) StartBackgroundSchedulers() {
	g.schedMu.Lock()
	if g.schedStarted {
		g.schedMu.Unlock()
		return
	}
	g.schedStarted = true
	interval := g.schedTickInterval
	if interval <= 0 {
		interval = 15 * time.Second
	}
	g.schedMu.Unlock()

	g.asyncWG.Go(func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		g.runBackgroundSchedulerTick(g.schedulerNow())
		for {
			select {
			case <-g.baseCtx.Done():
				return
			case <-ticker.C:
				g.runBackgroundSchedulerTick(g.schedulerNow())
			}
		}
	})
}

func (g *Gateway) runBackgroundSchedulerTick(now time.Time) {
	if g.baseCtx.Err() != nil {
		return
	}
	if g.autoScheduler != nil {
		g.autoScheduler.CheckClockJump(now, 0)
	}
	minuteBucket := now.UTC().Truncate(time.Minute)
	g.pruneStaleFiredMinutes(minuteBucket)
	for _, auto := range g.listAutomationsSortedPB() {
		g.maybeFireScheduledAutomation(auto, now, minuteBucket)
	}
	g.maybeArchiveColdSessions(now)
}

func (g *Gateway) maybeFireScheduledAutomation(auto *clefpb.Automation, now, minuteBucket time.Time) {
	if auto == nil || !auto.GetEnabled() {
		return
	}
	kind, due := isAutomationDue(auto, now)
	if !due {
		return
	}
	if !g.claimAutomationMinute(auto.GetId(), minuteBucket) {
		return
	}
	if _, err := g.runAutomationWithTrigger(g.baseCtx, auto.GetId(), kind, false); err != nil {
		slog.Warn("scheduled automation run failed", "automationId", auto.GetId(), "trigger", kind, "err", err)
	}
}

func isAutomationDue(auto *clefpb.Automation, now time.Time) (string, bool) {
	kind := strings.ToLower(strings.TrimSpace(auto.GetTriggerKind()))
	switch kind {
	case "cron":
		matched, err := automations.MatchesCron(auto.GetSchedule(), now.UTC())
		return kind, err == nil && matched
	case "one_shot":
		dueAt, err := time.Parse(time.RFC3339, strings.TrimSpace(auto.GetSchedule()))
		if err != nil || now.Before(dueAt) {
			return kind, false
		}
		if lastStr := strings.TrimSpace(auto.GetLastRunAt()); lastStr != "" {
			if lastRun, parseErr := time.Parse(time.RFC3339, lastStr); parseErr == nil && !lastRun.Before(dueAt) {
				return kind, false
			}
		}
		return kind, true
	default:
		return kind, false
	}
}

func (g *Gateway) pruneStaleFiredMinutes(currentMinute time.Time) {
	g.schedMu.Lock()
	defer g.schedMu.Unlock()
	for id, firedAt := range g.schedFiredMinute {
		if !firedAt.Equal(currentMinute) {
			delete(g.schedFiredMinute, id)
		}
	}
}

func (g *Gateway) claimAutomationMinute(automationID string, minuteBucket time.Time) bool {
	g.schedMu.Lock()
	defer g.schedMu.Unlock()
	if prev, ok := g.schedFiredMinute[automationID]; ok && prev.Equal(minuteBucket) {
		return false
	}
	g.schedFiredMinute[automationID] = minuteBucket
	return true
}

func (g *Gateway) maybeArchiveColdSessions(now time.Time) {
	if g.cfg.Sessions == nil {
		return
	}
	g.schedMu.Lock()
	archiveEvery := g.schedArchiveInterval
	if archiveEvery <= 0 {
		archiveEvery = 24 * time.Hour
	}
	if !g.lastArchiveAt.IsZero() && now.Sub(g.lastArchiveAt) < archiveEvery {
		g.schedMu.Unlock()
		return
	}
	g.lastArchiveAt = now
	g.schedMu.Unlock()

	if archived, err := g.cfg.Sessions.ArchiveColdSessions(7 * 24 * time.Hour); err != nil {
		slog.Warn("archive cold sessions failed", "err", err)
	} else if len(archived) > 0 {
		slog.Info("archived cold sessions", "count", len(archived))
	}
}

func (g *Gateway) opProfilesList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	return &clefpb.ListProfilesResponse{Profiles: g.listProfilesSortedPB()}, nil
}

func (g *Gateway) opProfilesUpsert(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.AgentProfile
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.upsertAgentProfileInternal(&in)
}

func (g *Gateway) opProfilesDelete(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteProfileRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	deleted, err := g.deleteAgentProfileInternal(in.GetProfileId())
	if err != nil {
		return nil, err
	}
	return &clefpb.DeleteProfileResponse{
		ProfileId: strings.TrimSpace(in.GetProfileId()),
		Deleted:   deleted,
	}, nil
}

func (g *Gateway) opAutomationsList(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	return &clefpb.ListAutomationsResponse{Automations: g.listAutomationsSortedPB()}, nil
}

func (g *Gateway) opAutomationsUpsert(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.Automation
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.upsertAutomationInternal(&in)
}

func (g *Gateway) opAutomationsDelete(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteAutomationRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	deleted, err := g.deleteAutomationInternal(in.GetAutomationId())
	if err != nil {
		return nil, err
	}
	return &clefpb.DeleteAutomationResponse{
		AutomationId: strings.TrimSpace(in.GetAutomationId()),
		Deleted:      deleted,
	}, nil
}

func (g *Gateway) opAutomationsRun(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.RunAutomationRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	return g.runAutomationInternal(ctx, in.GetAutomationId())
}

func (g *Gateway) ensureSessionMetaExists(sessionID, projectID, toolID, prompt string) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return
	}
	g.stateMu.Lock()
	if g.sessionsMeta[sid] != nil {
		g.stateMu.Unlock()
		return
	}
	title := strings.TrimSpace(prompt)
	if idx := strings.IndexByte(title, '\n'); idx >= 0 {
		title = strings.TrimSpace(title[:idx])
	}
	if len([]rune(title)) > 48 {
		title = string([]rune(title)[:48])
	}
	sess := &clefpb.Session{
		Id:               sid,
		Title:            fallbackStr(title, "New Session"),
		ProjectId:        strings.TrimSpace(projectID),
		SandboxProfileId: "default",
		ToolId:           fallbackStr(toolID, "claude"),
		PermissionMode:   g.permissionMode,
		UpdatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	g.sessionsMeta[sid] = sess
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, sess)
}

func (g *Gateway) resolveSessionAgentProfilePrompt(sessionID string) string {
	sess := g.sessionSnapshot(sessionID)
	if sess == nil {
		return ""
	}
	pid := strings.TrimSpace(sess.GetAgentProfileId())
	if pid == "" {
		return ""
	}
	g.stateMu.RLock()
	orig := g.profiles[pid]
	var prof *clefpb.AgentProfile
	if orig != nil {
		prof = proto.Clone(orig).(*clefpb.AgentProfile)
	}
	g.stateMu.RUnlock()
	if prof == nil {
		return ""
	}
	header := fmt.Sprintf("Active Solir Employee: %s", prof.GetName())
	if role := strings.TrimSpace(prof.GetRole()); role != "" {
		header += fmt.Sprintf(" (%s)", role)
	}
	parts := []string{header}
	if desc := strings.TrimSpace(prof.GetDescription()); desc != "" {
		parts = append(parts, desc)
	}
	if sys := strings.TrimSpace(prof.GetSystemPrompt()); sys != "" {
		parts = append(parts, sys)
	}
	return strings.Join(parts, "\n")
}

func (g *Gateway) incrementSessionProfileCompletedCount(sessionID string) {
	sess := g.sessionSnapshot(sessionID)
	if sess == nil {
		return
	}
	pid := strings.TrimSpace(sess.GetAgentProfileId())
	if pid == "" {
		return
	}
	g.stateMu.Lock()
	orig := g.profiles[pid]
	if orig == nil {
		g.stateMu.Unlock()
		return
	}
	updated := proto.Clone(orig).(*clefpb.AgentProfile)
	updated.CompletedCount++
	g.profiles[pid] = updated
	g.profilesInitialized = true
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishProfilesSync()
}

func combinePromptSections(primary, secondary string) string {
	p := strings.TrimSpace(primary)
	s := strings.TrimSpace(secondary)
	if p == "" {
		return s
	}
	if s == "" {
		return p
	}
	return p + "\n\n" + s
}
