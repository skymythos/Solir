package clef

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/automations"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const automationCompleted = "completed"

func sortByName[T interface{ GetName() string }](items []T) []T {
	slices.SortStableFunc(items, func(a, b T) int {
		return strings.Compare(strings.ToLower(a.GetName()), strings.ToLower(b.GetName()))
	})
	return items
}

func (g *Gateway) listProfilesSortedPB() []*clefpb.AgentProfile {
	g.stateMu.RLock()
	profiles := snapshotMessages(g.profiles)
	g.stateMu.RUnlock()
	return sortByName(profiles)
}

func (g *Gateway) listAutomationsSortedPB() []*clefpb.Automation {
	g.stateMu.RLock()
	automations := snapshotMessages(g.automations)
	g.stateMu.RUnlock()
	return sortByName(automations)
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
	g.stateMu.Unlock()

	g.savePersistedState()
	g.publishProfilesSync()
	return proto.CloneOf(next), nil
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
	wakeSettle := max(in.GetWakeSettleSec(), 0)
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
	return proto.CloneOf(next), nil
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
	id := strings.TrimSpace(automationID)
	if id == "" {
		return nil, fmt.Errorf("automation_id is required")
	}
	auto := g.automationSnapshot(id)
	if auto == nil {
		return nil, fmt.Errorf("automation %q not found", id)
	}

	now := time.Now()
	runID := fmt.Sprintf("run-%d", now.UTC().UnixNano())
	var runRec *clefpb.AutomationRunRecord
	if g.autoScheduler != nil {
		allowed, rec := g.autoScheduler.EvaluateRunGate(ctx, automations.PrecheckRequest{
			RunID:          runID,
			AutomationID:   id,
			WorkDir:        g.resolveProjectDir(auto.GetProjectId()),
			PrecheckCmd:    auto.GetPrecheckCmd(),
			MaxConcurrency: int(auto.GetMaxConcurrency()),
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

	if err := g.recordDispatchedUserPrompt(sess, runID, toolID, auto.GetPrompt()); err != nil {
		g.finalizeAutomationRun(id, sess.GetId(), runRec, err)
		return nil, err
	}
	if g.autoScheduler != nil && runRec != nil {
		runRec.SessionId = sess.GetId()
		g.autoScheduler.RecordRun(runRec)
		g.publishAutomationRunSync(runRec)
	}

	g.markAutomationRunDispatched(id, now.UTC().Format(time.RFC3339))

	sendReq := &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ToolId:    toolID,
		Prompt:    auto.GetPrompt(),
	}
	g.setSessionRunStatus(sess.GetId(), "running")
	var recCopy *clefpb.AutomationRunRecord
	if runRec != nil {
		recCopy = proto.CloneOf(runRec)
	}
	g.asyncWG.Go(func() {
		var submitErr error
		defer func() {
			g.finalizeAutomationRun(id, sess.GetId(), recCopy, submitErr)
		}()
		runCtx := g.baseCtx
		submitErr = g.cfg.Loop.Submit(runCtx, sess.GetId(), func(turnCtx context.Context) error {
			return g.executeAgentTurn(turnCtx, nil, runID, sendReq)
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
		auto = proto.CloneOf(orig)
	}
	g.stateMu.RUnlock()
	return auto
}

func (g *Gateway) markAutomationRunDispatched(id, nowStr string) {
	g.stateMu.Lock()
	if cur := g.automations[id]; cur != nil {
		updated := proto.CloneOf(cur)
		updated.LastRunAt = nowStr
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
		finished := proto.CloneOf(runRec)
		if sessionID != "" {
			finished.SessionId = sessionID
		}
		finished.FinishedAt = time.Now().UTC().Format(time.RFC3339)
		finished.Status = automationCompleted
		if runErr != nil {
			finished.Status = automations.StatusFailed
		}
		g.autoScheduler.RecordRun(finished)
		g.publishAutomationRunSync(finished)
	}
	g.autoScheduler.ReleaseSlot(automationID)
}

func (g *Gateway) NotifySystemWake() {
	if g.autoScheduler == nil {
		return
	}
	g.autoScheduler.NotifyWake()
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
		prof = proto.CloneOf(orig)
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
	updated := proto.CloneOf(orig)
	updated.CompletedCount++
	g.profiles[pid] = updated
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
