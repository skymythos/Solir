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
		Schedule:       fallbackStr(in.GetSchedule(), "manual"),
		Enabled:        in.GetEnabled(),
		LastRunAt:      lastRunAt,
		TriggerKind:    fallbackStr(in.GetTriggerKind(), "manual"),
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
	g.stateMu.RLock()
	orig := g.automations[id]
	var auto *clefpb.Automation
	if orig != nil {
		auto = proto.Clone(orig).(*clefpb.Automation)
	}
	g.stateMu.RUnlock()
	if auto == nil {
		return nil, fmt.Errorf("automation %q not found", id)
	}

	runID := fmt.Sprintf("run-%d", time.Now().UTC().UnixNano())
	if g.autoScheduler != nil {
		workDir := g.resolveProjectDir(auto.GetProjectId())
		allowed, runRec := g.autoScheduler.EvaluateRunGate(ctx, automations.PrecheckRequest{
			RunID:          runID,
			AutomationID:   id,
			TriggerKind:    fallbackStr(auto.GetTriggerKind(), "manual"),
			WorkDir:        workDir,
			PrecheckCmd:    auto.GetPrecheckCmd(),
			MaxConcurrency: int(auto.GetMaxConcurrency()),
			WakeSettleSec:  int(auto.GetWakeSettleSec()),
			ForceManual:    true,
		})
		if !allowed {
			g.publishAutomationRunSync(runRec)
			return &clefpb.TurnEvent{RunId: runID}, nil
		}
		g.publishAutomationRunSync(runRec)
	}

	toolID := fallbackStr(auto.GetToolId(), "claude")
	sess, err := g.createSessionInternal(ctx, &clefpb.CreateSessionRequest{
		Title:     "[Auto] " + auto.GetName(),
		ProjectId: auto.GetProjectId(),
		ToolId:    toolID,
	})
	if err != nil {
		if g.autoScheduler != nil {
			g.autoScheduler.ReleaseSlot(id)
		}
		return nil, err
	}

	nowStr := time.Now().UTC().Format(time.RFC3339)
	g.stateMu.Lock()
	if cur := g.automations[id]; cur != nil {
		updated := proto.Clone(cur).(*clefpb.Automation)
		updated.LastRunAt = nowStr
		g.automations[id] = updated
	}
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishAutomationsSync()

	g.recordDispatchedUserPrompt(sess.GetId(), runID, toolID, auto.GetPrompt())
	sendReq := &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ProjectId: auto.GetProjectId(),
		ToolId:    toolID,
		Prompt:    auto.GetPrompt(),
	}
	g.setSessionRunStatus(sess.GetId(), "running")
	g.asyncWG.Go(func() {
		if g.autoScheduler != nil {
			defer g.autoScheduler.ReleaseSlot(id)
		}
		runCtx := g.baseCtx
		if submitErr := g.cfg.Loop.Submit(runCtx, sess.GetId(), func(turnCtx context.Context) error {
			return g.executeAgentTurn(turnCtx, nil, sess.GetId(), runID, toolID, auto.GetPrompt(), sendReq)
		}); submitErr != nil {
			slog.Debug("automation run submit ended", "automationId", id, "sessionId", sess.GetId(), "err", submitErr)
		}
	})

	return &clefpb.TurnEvent{SessionId: sess.GetId(), RunId: runID}, nil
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
