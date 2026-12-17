package clef

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"sort"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/maas"
)

type legacyIMChannelRecord struct {
	ID                      string `json:"id"`
	Provider                string `json:"provider"`
	DisplayName             string `json:"displayName"`
	AppID                   string `json:"appId"`
	DefaultChatID           string `json:"defaultChatId"`
	DefaultProjectID        string `json:"defaultProjectId"`
	Locale                  string `json:"locale"`
	Enabled                 bool   `json:"enabled"`
	AllowNonRedlineApproval bool   `json:"allowNonRedlineApproval"`
	CredentialKeyRef        string `json:"credentialKeyRef"`
}

type persistedProjectRecord struct {
	ID                string   `json:"id"`
	Name              string   `json:"name"`
	Dir               string   `json:"dir"`
	Dirs              []string `json:"dirs,omitempty"`
	Branch            string   `json:"branch"`
	CoordinatorTool   string   `json:"coordinatorTool"`
	IsGitRepo         bool     `json:"isGitRepo"`
	Archived          bool     `json:"archived"`
	MainSessionID     string   `json:"mainSessionId,omitempty"`
	ExecutionEnv      int32    `json:"executionEnv,omitempty"`
	ClusterID         string   `json:"clusterId,omitempty"`
	RemoteWorkspaceID string   `json:"remoteWorkspaceId,omitempty"`
	BoundDirectoryIDs []string `json:"boundDirectoryIds,omitempty"`
}

type persistedSessionRecord struct {
	ID                string `json:"id"`
	Title             string `json:"title"`
	ProjectID         string `json:"projectId,omitempty"`
	WorktreePath      string `json:"worktreePath,omitempty"`
	Branch            string `json:"branch,omitempty"`
	BaseCommit        string `json:"baseCommit,omitempty"`
	WorktreeMode      string `json:"worktreeMode,omitempty"`
	AgentProfileID    string `json:"agentProfileId,omitempty"`
	SandboxProfileID  string `json:"sandboxProfileId,omitempty"`
	ParentSessionID   string `json:"parentSessionId,omitempty"`
	ToolID            string `json:"toolId"`
	Model             string `json:"model,omitempty"`
	Effort            string `json:"effort,omitempty"`
	PermissionMode    int32  `json:"permissionMode"`
	Epoch             int64  `json:"epoch,omitempty"`
	LastSeq           int64  `json:"lastSeq,omitempty"`
	EventCount        int32  `json:"eventCount,omitempty"`
	PendingApproval   bool   `json:"pendingApproval,omitempty"`
	UpdatedAt         string `json:"updatedAt,omitempty"`
	Archived          bool   `json:"archived,omitempty"`
	Pinned            bool   `json:"pinned,omitempty"`
	ExecutionEnv      int32  `json:"executionEnv,omitempty"`
	ClusterID         string `json:"clusterId,omitempty"`
	RemoteWorkspaceID string `json:"remoteWorkspaceId,omitempty"`
	RemoteProjectRole string `json:"remoteProjectRole,omitempty"`
}

type persistedWorkspaceTabRecord struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Title       string `json:"title"`
	TargetID    string `json:"targetId,omitempty"`
	ProjectID   string `json:"projectId,omitempty"`
	SessionID   string `json:"sessionId,omitempty"`
	Pinned      bool   `json:"pinned,omitempty"`
	Order       int32  `json:"order"`
	IsPreview   bool   `json:"isPreview,omitempty"`
	OpenerTabID string `json:"openerTabId,omitempty"`
}

type persistedAgentProfileRecord struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Role           string `json:"role,omitempty"`
	Description    string `json:"description,omitempty"`
	DefaultToolID  string `json:"defaultToolId,omitempty"`
	SystemPrompt   string `json:"systemPrompt,omitempty"`
	CompletedCount int32  `json:"completedCount,omitempty"`
}

type persistedAutomationRecord struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	ProjectID      string `json:"projectId,omitempty"`
	ToolID         string `json:"toolId,omitempty"`
	Prompt         string `json:"prompt"`
	Schedule       string `json:"schedule,omitempty"`
	Enabled        bool   `json:"enabled"`
	LastRunAt      string `json:"lastRunAt,omitempty"`
	TriggerKind    string `json:"triggerKind,omitempty"`
	PrecheckCmd    string `json:"precheckCmd,omitempty"`
	MaxConcurrency int32  `json:"maxConcurrency,omitempty"`
	WakeSettleSec  int32  `json:"wakeSettleSec,omitempty"`
	TriggerFilter  string `json:"triggerFilter,omitempty"`
}

type persistedDurableExitProof struct {
	ExitCode         int32  `json:"exitCode,omitempty"`
	OutputSHA256     string `json:"outputSha256,omitempty"`
	FinishedAtUnixMs int64  `json:"finishedAtUnixMs,omitempty"`
	Proven           bool   `json:"proven,omitempty"`
}

type persistedDagTask struct {
	ID              string                     `json:"id"`
	ProjectID       string                     `json:"projectId"`
	Title           string                     `json:"title"`
	SessionID       string                     `json:"sessionId,omitempty"`
	ToolID          string                     `json:"toolId,omitempty"`
	DependsOn       []string                   `json:"dependsOn,omitempty"`
	GateID          string                     `json:"gateId,omitempty"`
	Status          int32                      `json:"status,omitempty"`
	WorktreeDrifted bool                       `json:"worktreeDrifted,omitempty"`
	BaseCommit      string                     `json:"baseCommit,omitempty"`
	ExitProof       *persistedDurableExitProof `json:"exitProof,omitempty"`
	UpdatedAt       string                     `json:"updatedAt,omitempty"`
	Prompt          string                     `json:"prompt,omitempty"`
	UseWorktree     bool                       `json:"useWorktree,omitempty"`
}

type persistedDecisionGate struct {
	ID         string `json:"id"`
	ProjectID  string `json:"projectId"`
	Title      string `json:"title"`
	Prompt     string `json:"prompt,omitempty"`
	Resolved   bool   `json:"resolved,omitempty"`
	Approved   bool   `json:"approved,omitempty"`
	ResolvedBy string `json:"resolvedBy,omitempty"`
	ResolvedAt string `json:"resolvedAt,omitempty"`
}

type persistedProjectDAG struct {
	ProjectID string                  `json:"projectId"`
	Revision  int64                   `json:"revision,omitempty"`
	Tasks     []persistedDagTask      `json:"tasks,omitempty"`
	Gates     []persistedDecisionGate `json:"gates,omitempty"`
}

type persistedQueuedMessage struct {
	ID          string   `json:"id"`
	SessionID   string   `json:"sessionId"`
	Prompt      string   `json:"prompt"`
	Model       string   `json:"model,omitempty"`
	Effort      string   `json:"effort,omitempty"`
	Attachments []string `json:"attachments,omitempty"`
	Position    int32    `json:"position,omitempty"`
	CreatedAt   string   `json:"createdAt,omitempty"`
}

type persistedCheckpoint struct {
	CheckpointID string `json:"checkpointId"`
	SessionID    string `json:"sessionId"`
	UserEventSeq int64  `json:"userEventSeq"`
	TreeSHA      string `json:"treeSha,omitempty"`
	WorkDir      string `json:"workDir,omitempty"`
	Prompt       string `json:"prompt,omitempty"`
	CreatedAt    string `json:"createdAt,omitempty"`
}

type persistedSubagentActivity struct {
	ID              string   `json:"id"`
	ParentSessionID string   `json:"parentSessionId"`
	ChildSessionID  string   `json:"childSessionId,omitempty"`
	Role            string   `json:"role,omitempty"`
	ToolID          string   `json:"toolId,omitempty"`
	Model           string   `json:"model,omitempty"`
	Status          int32    `json:"status,omitempty"`
	Summary         string   `json:"summary,omitempty"`
	UpdatedAt       string   `json:"updatedAt,omitempty"`
	Prompt          string   `json:"prompt,omitempty"`
	Output          string   `json:"output,omitempty"`
	StartedAtUnixMs int64    `json:"startedAtUnixMs,omitempty"`
	DurationMs      int64    `json:"durationMs,omitempty"`
	InputTokens     int64    `json:"inputTokens,omitempty"`
	OutputTokens    int64    `json:"outputTokens,omitempty"`
	ToolCalls       []string `json:"toolCalls,omitempty"`
}

type persistedGatewayState struct {
	LastDaemonEpoch          int64                                  `json:"lastDaemonEpoch,omitempty"`
	PermissionMode           int32                                  `json:"permissionMode,omitempty"`
	Locale                   string                                 `json:"locale,omitempty"`
	LocalePrefSeq            int64                                  `json:"localePrefSeq,omitempty"`
	Projects                 []persistedProjectRecord               `json:"projects,omitempty"`
	Sessions                 []persistedSessionRecord               `json:"sessions,omitempty"`
	Profiles                 []persistedAgentProfileRecord          `json:"profiles,omitempty"`
	ProfilesInitialized      bool                                   `json:"profilesInitialized,omitempty"`
	Automations              []persistedAutomationRecord            `json:"automations,omitempty"`
	WorkspaceTabs            []persistedWorkspaceTabRecord          `json:"workspaceTabs,omitempty"`
	ActiveWorkspaceTabID     string                                 `json:"activeWorkspaceTabId,omitempty"`
	WorkspaceLayoutMode      string                                 `json:"workspaceLayoutMode,omitempty"`
	MaasProviders            []*maas.MaasProvider                   `json:"maasProviders,omitempty"`
	MaasRouting              map[string]maas.CLIRoutingConfig       `json:"maasRouting,omitempty"`
	CoordinationWaves        []persistedCoordinationWave            `json:"coordinationWaves,omitempty"`
	PendingWakeups           []persistedPendingWakeup               `json:"pendingWakeups,omitempty"`
	WaveDepthByParent        map[string]int                         `json:"waveDepthByParent,omitempty"`
	ProjectDAGs              []persistedProjectDAG                  `json:"projectDags,omitempty"`
	SessionQueues            map[string][]persistedQueuedMessage    `json:"sessionQueues,omitempty"`
	SessionCheckpoints       map[string][]persistedCheckpoint       `json:"sessionCheckpoints,omitempty"`
	Subagents                map[string][]persistedSubagentActivity `json:"subagents,omitempty"`
	ConnectorActiveClusterID string                                 `json:"connectorActiveClusterId,omitempty"`
	ConnectorProfiles        []connector.ClusterProfile             `json:"connectorProfiles,omitempty"`
	RemoteConvBySession      map[string]string                      `json:"remoteConvBySession,omitempty"`
	ImChannels               []legacyIMChannelRecord                `json:"imChannels,omitempty"`
}

func defaultMaasRouting() map[string]maas.CLIRoutingConfig {
	out := make(map[string]maas.CLIRoutingConfig, len(maas.TargetCLIs))
	for _, cli := range maas.TargetCLIs {
		out[cli] = maas.CLIRoutingConfig{Mode: "native"}
	}
	return out
}

func (g *Gateway) stateMetaPath() string {
	if g.cfg.SolirHome == "" {
		return ""
	}
	return filepath.Join(g.cfg.SolirHome, "meta", "gateway_state.json")
}

func (g *Gateway) loadPersistedState() {
	var prevEpoch int64
	path := g.stateMetaPath()
	if st, ok := readPersistedGatewayState(path); ok {
		prevEpoch = st.LastDaemonEpoch
		g.applyLoadedGatewayState(st)
	}
	g.mergeSessionLogSummaries()
	g.reconcilePersistedWavesOnStartup()
	if g.cfg.Bus != nil {
		g.cfg.Bus.EnsureEpochAfter(prevEpoch)
	}
	if path != "" {
		g.savePersistedState()
	}
	g.refreshScrubberSecrets()
}

func readPersistedGatewayState(path string) (persistedGatewayState, bool) {
	if path == "" {
		return persistedGatewayState{}, false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return persistedGatewayState{}, false
	}
	var st persistedGatewayState
	if uErr := json.Unmarshal(raw, &st); uErr != nil {
		slog.Debug("gateway state unmarshal skipped", "err", uErr)
		return persistedGatewayState{}, false
	}
	return st, true
}

func (g *Gateway) applyLoadedGatewayState(st persistedGatewayState) {
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	if st.PermissionMode != 0 {
		g.permissionMode = clefpb.PermissionMode(st.PermissionMode)
	}
	if st.Locale != "" {
		g.locale = st.Locale
		g.localePrefSeq = st.LocalePrefSeq
	}
	g.restoreProjectsLocked(st.Projects)
	g.restoreSessionsLocked(st.Sessions)
	g.restoreProfilesLocked(st.Profiles, st.ProfilesInitialized)
	g.restoreAutomationsLocked(st.Automations)
	g.ensureProjectMainSessionsLocked()
	g.restoreWorkspaceTabsLocked(st.WorkspaceTabs, st.ActiveWorkspaceTabID, st.WorkspaceLayoutMode)
	for _, prov := range st.MaasProviders {
		if prov != nil && prov.ID != "" {
			prov.MaskedAPIKey = ""
			g.maasProviders[prov.ID] = prov
		}
	}
	maps.Copy(g.maasRouting, st.MaasRouting)
	g.restoreAsyncCoordinationState(st.CoordinationWaves, st.PendingWakeups, st.WaveDepthByParent)
	g.restoreSessionCheckpointsLocked(st.SessionCheckpoints)
	g.restoreOrchestrationState(st.ProjectDAGs, st.SessionQueues, st.Subagents)
	g.restoreRemoteConvAliases(st.RemoteConvBySession)
	if g.connector != nil && (st.ConnectorActiveClusterID != "" || len(st.ConnectorProfiles) > 0) {
		g.connector.LoadPersisted(st.ConnectorActiveClusterID, st.ConnectorProfiles)
	}
	if len(st.ImChannels) > 0 {
		g.legacyIMChannels = append([]legacyIMChannelRecord(nil), st.ImChannels...)
	}
}

func (g *Gateway) restoreProjectsLocked(items []persistedProjectRecord) {
	for _, p := range items {
		if p.ID == "" {
			continue
		}
		g.projectsMeta[p.ID] = &clefpb.Project{
			Id: p.ID, Name: p.Name, Dir: p.Dir, Dirs: p.Dirs,
			Branch: p.Branch, CoordinatorTool: p.CoordinatorTool,
			IsGitRepo: p.IsGitRepo, Archived: p.Archived,
			MainSessionId:     p.MainSessionID,
			ExecutionEnv:      clefpb.ExecutionEnvironment(p.ExecutionEnv),
			ClusterId:         p.ClusterID,
			RemoteWorkspaceId: p.RemoteWorkspaceID,
			BoundDirectoryIds: p.BoundDirectoryIDs,
		}
	}
}

func (g *Gateway) restoreSessionsLocked(items []persistedSessionRecord) {
	for _, s := range items {
		if s.ID == "" {
			continue
		}
		g.sessionsMeta[s.ID] = &clefpb.Session{
			Id:                s.ID,
			Title:             s.Title,
			ProjectId:         s.ProjectID,
			WorktreePath:      s.WorktreePath,
			Branch:            s.Branch,
			BaseCommit:        s.BaseCommit,
			WorktreeMode:      s.WorktreeMode,
			AgentProfileId:    s.AgentProfileID,
			SandboxProfileId:  fallbackStr(s.SandboxProfileID, "default"),
			ParentSessionId:   s.ParentSessionID,
			ToolId:            fallbackStr(s.ToolID, "claude"),
			Model:             s.Model,
			Effort:            s.Effort,
			PermissionMode:    clefpb.PermissionMode(s.PermissionMode),
			Epoch:             s.Epoch,
			LastSeq:           s.LastSeq,
			EventCount:        s.EventCount,
			PendingApproval:   s.PendingApproval,
			UpdatedAt:         s.UpdatedAt,
			Archived:          s.Archived,
			Pinned:            s.Pinned,
			ExecutionEnv:      clefpb.ExecutionEnvironment(s.ExecutionEnv),
			ClusterId:         s.ClusterID,
			RemoteWorkspaceId: s.RemoteWorkspaceID,
			RemoteProjectRole: s.RemoteProjectRole,
		}
	}
}

func (g *Gateway) ensureProjectMainSessionsLocked() {
	nowStr := time.Now().UTC().Format(time.RFC3339)
	for _, proj := range g.projectsMeta {
		if proj == nil || proj.GetArchived() || proj.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
			continue
		}
		if g.hasValidMainSessionLocked(proj.GetMainSessionId()) {
			continue
		}
		if existingID := g.findDirectProjectSessionLocked(proj.GetId()); existingID != "" {
			proj.MainSessionId = existingID
			continue
		}
		mainID := fmt.Sprintf("sess-main-%s", proj.GetId())
		g.sessionsMeta[mainID] = &clefpb.Session{
			Id:               mainID,
			Title:            fallbackStr(proj.GetName(), "Project"),
			ProjectId:        proj.GetId(),
			WorktreeMode:     "direct",
			SandboxProfileId: "default",
			ToolId:           fallbackStr(proj.GetCoordinatorTool(), "claude"),
			PermissionMode:   g.permissionMode,
			UpdatedAt:        nowStr,
		}
		proj.MainSessionId = mainID
	}
}

func (g *Gateway) hasValidMainSessionLocked(sessionID string) bool {
	if sessionID == "" {
		return false
	}
	sess := g.sessionsMeta[sessionID]
	return sess != nil && !sess.GetArchived()
}

func (g *Gateway) findDirectProjectSessionLocked(projectID string) string {
	for id, sess := range g.sessionsMeta {
		if sess == nil || sess.GetArchived() {
			continue
		}
		if sess.GetProjectId() == projectID && sess.GetParentSessionId() == "" && sess.GetWorktreeMode() != "worktree" {
			return id
		}
	}
	return ""
}

func (g *Gateway) restoreWorkspaceTabsLocked(items []persistedWorkspaceTabRecord, activeID, layoutMode string) {
	tabs := make([]*clefpb.WorkspaceTab, 0, len(items))
	for _, t := range items {
		if t.ID == "" {
			continue
		}
		tabs = append(tabs, &clefpb.WorkspaceTab{
			Id:          t.ID,
			Kind:        t.Kind,
			Title:       t.Title,
			TargetId:    t.TargetID,
			ProjectId:   t.ProjectID,
			SessionId:   t.SessionID,
			Pinned:      t.Pinned,
			Order:       t.Order,
			IsPreview:   t.IsPreview,
			OpenerTabId: t.OpenerTabID,
		})
	}
	sort.Slice(tabs, func(i, j int) bool {
		if tabs[i].GetOrder() == tabs[j].GetOrder() {
			return tabs[i].GetId() < tabs[j].GetId()
		}
		return tabs[i].GetOrder() < tabs[j].GetOrder()
	})
	g.workspaceTabs = tabs
	g.activeWorkspaceTabID = activeID
	g.workspaceLayoutMode = normalizeWorkspaceLayoutMode(layoutMode)
}

func (g *Gateway) restoreProfilesLocked(items []persistedAgentProfileRecord, initialized bool) {
	if !initialized && len(items) == 0 {
		return
	}
	g.profilesInitialized = true
	restored := make(map[string]*clefpb.AgentProfile, len(items))
	for _, p := range items {
		if p.ID == "" {
			continue
		}
		restored[p.ID] = &clefpb.AgentProfile{
			Id:             p.ID,
			Name:           p.Name,
			Role:           p.Role,
			Description:    p.Description,
			DefaultToolId:  fallbackStr(p.DefaultToolID, "claude"),
			SystemPrompt:   p.SystemPrompt,
			CompletedCount: p.CompletedCount,
		}
	}
	g.profiles = restored
}

func (g *Gateway) restoreAutomationsLocked(items []persistedAutomationRecord) {
	for _, a := range items {
		if a.ID == "" {
			continue
		}
		g.automations[a.ID] = &clefpb.Automation{
			Id:             a.ID,
			Name:           a.Name,
			ProjectId:      a.ProjectID,
			ToolId:         fallbackStr(a.ToolID, "claude"),
			Prompt:         a.Prompt,
			Schedule:       fallbackStr(a.Schedule, "manual"),
			Enabled:        a.Enabled,
			LastRunAt:      a.LastRunAt,
			TriggerKind:    fallbackStr(a.TriggerKind, "manual"),
			PrecheckCmd:    a.PrecheckCmd,
			MaxConcurrency: a.MaxConcurrency,
			WakeSettleSec:  a.WakeSettleSec,
			TriggerFilter:  a.TriggerFilter,
		}
	}
}

func (g *Gateway) mergeSessionLogSummaries() {
	if g.cfg.Sessions == nil {
		return
	}
	summaries := g.cfg.Sessions.ListSummaries()
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	for _, sum := range summaries {
		if sum.ID == "" {
			continue
		}
		if existing, ok := g.sessionsMeta[sum.ID]; ok {
			existing.Epoch = sum.Epoch
			existing.LastSeq = sum.LastSeq
			existing.EventCount = clampInt32(sum.EventCount)
			existing.PendingApproval = sum.PendingApproval
			continue
		}
		g.sessionsMeta[sum.ID] = &clefpb.Session{
			Id:               sum.ID,
			Title:            fallbackStr(sum.Title, "New Session"),
			ProjectId:        sum.ProjectID,
			SandboxProfileId: "default",
			ToolId:           fallbackStr(sum.CLI, "claude"),
			PermissionMode:   g.permissionMode,
			Epoch:            sum.Epoch,
			LastSeq:          sum.LastSeq,
			EventCount:       clampInt32(sum.EventCount),
			PendingApproval:  sum.PendingApproval,
			UpdatedAt:        sum.UpdatedAt.UTC().Format(time.RFC3339),
			Archived:         sum.Archived,
		}
	}
}

func (g *Gateway) savePersistedState() {
	path := g.stateMetaPath()
	if path == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		slog.Debug("create meta dir failed", "err", err)
		return
	}
	snap := g.snapshotPersistPayload()
	raw, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		slog.Debug("marshal gateway state failed", "err", err)
		return
	}
	if wErr := writeAtomicMetaFile(path, raw); wErr != nil {
		slog.Debug("save gateway state failed", "err", wErr)
	}
}

func (g *Gateway) snapshotPersistPayload() persistedGatewayState {
	var epoch int64
	if g.cfg.Bus != nil {
		epoch = g.cfg.Bus.PublicationEpoch()
	}
	waves, wakeups, waveDepths := g.snapshotAsyncCoordinationState()
	projectDAGs, sessionQueues, subagents := g.snapshotOrchestrationState()

	g.stateMu.RLock()
	defer g.stateMu.RUnlock()

	projs := g.snapshotProjectsLocked()
	sessions := g.snapshotSessionsLocked()
	checkpoints := g.snapshotSessionCheckpointsLocked()
	profiles := g.snapshotProfilesLocked()
	profilesInitialized := g.profilesInitialized
	automations := g.snapshotAutomationsLocked()
	tabs := g.snapshotWorkspaceTabsLocked()
	provs := make([]*maas.MaasProvider, 0, len(g.maasProviders))
	for _, pr := range g.maasProviders {
		cp := *pr
		cp.MaskedAPIKey = ""
		provs = append(provs, &cp)
	}
	sort.Slice(provs, func(i, j int) bool { return provs[i].ID < provs[j].ID })
	routing := make(map[string]maas.CLIRoutingConfig, len(g.maasRouting))
	maps.Copy(routing, g.maasRouting)
	var connActive string
	var connProfiles []connector.ClusterProfile
	if g.connector != nil {
		snap := g.connector.Snapshot()
		connActive = snap.ActiveClusterID
		connProfiles = snap.Profiles
	}
	remoteConvMap := g.snapshotRemoteConvAliases()

	return persistedGatewayState{
		LastDaemonEpoch:          epoch,
		PermissionMode:           int32(g.permissionMode),
		Locale:                   g.locale,
		LocalePrefSeq:            g.localePrefSeq,
		Projects:                 projs,
		Sessions:                 sessions,
		Profiles:                 profiles,
		ProfilesInitialized:      profilesInitialized,
		Automations:              automations,
		WorkspaceTabs:            tabs,
		ActiveWorkspaceTabID:     g.activeWorkspaceTabID,
		WorkspaceLayoutMode:      normalizeWorkspaceLayoutMode(g.workspaceLayoutMode),
		MaasProviders:            provs,
		MaasRouting:              routing,
		CoordinationWaves:        waves,
		PendingWakeups:           wakeups,
		WaveDepthByParent:        waveDepths,
		ProjectDAGs:              projectDAGs,
		SessionQueues:            sessionQueues,
		SessionCheckpoints:       checkpoints,
		Subagents:                subagents,
		ConnectorActiveClusterID: connActive,
		ConnectorProfiles:        connProfiles,
		RemoteConvBySession:      remoteConvMap,
	}
}

func (g *Gateway) snapshotProjectsLocked() []persistedProjectRecord {
	projs := make([]persistedProjectRecord, 0, len(g.projectsMeta))
	for _, p := range g.projectsMeta {
		projs = append(projs, persistedProjectRecord{
			ID: p.GetId(), Name: p.GetName(), Dir: p.GetDir(), Dirs: p.GetDirs(),
			Branch: p.GetBranch(), CoordinatorTool: p.GetCoordinatorTool(),
			IsGitRepo: p.GetIsGitRepo(), Archived: p.GetArchived(),
			MainSessionID:     p.GetMainSessionId(),
			ExecutionEnv:      int32(p.GetExecutionEnv()),
			ClusterID:         p.GetClusterId(),
			RemoteWorkspaceID: p.GetRemoteWorkspaceId(),
			BoundDirectoryIDs: p.GetBoundDirectoryIds(),
		})
	}
	sort.Slice(projs, func(i, j int) bool { return projs[i].ID < projs[j].ID })
	return projs
}

func (g *Gateway) snapshotSessionsLocked() []persistedSessionRecord {
	sessions := make([]persistedSessionRecord, 0, len(g.sessionsMeta))
	for _, s := range g.sessionsMeta {
		sessions = append(sessions, persistedSessionRecord{
			ID:                s.GetId(),
			Title:             s.GetTitle(),
			ProjectID:         s.GetProjectId(),
			WorktreePath:      s.GetWorktreePath(),
			Branch:            s.GetBranch(),
			BaseCommit:        s.GetBaseCommit(),
			WorktreeMode:      s.GetWorktreeMode(),
			AgentProfileID:    s.GetAgentProfileId(),
			SandboxProfileID:  s.GetSandboxProfileId(),
			ParentSessionID:   s.GetParentSessionId(),
			ToolID:            s.GetToolId(),
			Model:             s.GetModel(),
			Effort:            s.GetEffort(),
			PermissionMode:    int32(s.GetPermissionMode()),
			Epoch:             s.GetEpoch(),
			LastSeq:           s.GetLastSeq(),
			EventCount:        s.GetEventCount(),
			PendingApproval:   s.GetPendingApproval(),
			UpdatedAt:         s.GetUpdatedAt(),
			Archived:          s.GetArchived(),
			Pinned:            s.GetPinned(),
			ExecutionEnv:      int32(s.GetExecutionEnv()),
			ClusterID:         s.GetClusterId(),
			RemoteWorkspaceID: s.GetRemoteWorkspaceId(),
			RemoteProjectRole: s.GetRemoteProjectRole(),
		})
	}
	sort.Slice(sessions, func(i, j int) bool { return sessions[i].ID < sessions[j].ID })
	return sessions
}

func (g *Gateway) snapshotWorkspaceTabsLocked() []persistedWorkspaceTabRecord {
	tabs := make([]persistedWorkspaceTabRecord, 0, len(g.workspaceTabs))
	for _, t := range g.workspaceTabs {
		tabs = append(tabs, persistedWorkspaceTabRecord{
			ID:          t.GetId(),
			Kind:        t.GetKind(),
			Title:       t.GetTitle(),
			TargetID:    t.GetTargetId(),
			ProjectID:   t.GetProjectId(),
			SessionID:   t.GetSessionId(),
			Pinned:      t.GetPinned(),
			Order:       t.GetOrder(),
			IsPreview:   t.GetIsPreview(),
			OpenerTabID: t.GetOpenerTabId(),
		})
	}
	return tabs
}

func (g *Gateway) snapshotProfilesLocked() []persistedAgentProfileRecord {
	out := make([]persistedAgentProfileRecord, 0, len(g.profiles))
	for _, p := range g.profiles {
		if p == nil || p.GetId() == "" {
			continue
		}
		out = append(out, persistedAgentProfileRecord{
			ID:             p.GetId(),
			Name:           p.GetName(),
			Role:           p.GetRole(),
			Description:    p.GetDescription(),
			DefaultToolID:  p.GetDefaultToolId(),
			SystemPrompt:   p.GetSystemPrompt(),
			CompletedCount: p.GetCompletedCount(),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (g *Gateway) snapshotAutomationsLocked() []persistedAutomationRecord {
	out := make([]persistedAutomationRecord, 0, len(g.automations))
	for _, a := range g.automations {
		if a == nil || a.GetId() == "" {
			continue
		}
		out = append(out, persistedAutomationRecord{
			ID:             a.GetId(),
			Name:           a.GetName(),
			ProjectID:      a.GetProjectId(),
			ToolID:         a.GetToolId(),
			Prompt:         a.GetPrompt(),
			Schedule:       a.GetSchedule(),
			Enabled:        a.GetEnabled(),
			LastRunAt:      a.GetLastRunAt(),
			TriggerKind:    a.GetTriggerKind(),
			PrecheckCmd:    a.GetPrecheckCmd(),
			MaxConcurrency: a.GetMaxConcurrency(),
			WakeSettleSec:  a.GetWakeSettleSec(),
			TriggerFilter:  a.GetTriggerFilter(),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func writeAtomicMetaFile(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (g *Gateway) refreshScrubberSecrets() {
	vals := g.secrets.Values()
	vals = append(vals, g.coordinatorSecrets()...)
	if g.relay != nil {
		vals = append(vals, g.relay.ActiveLeaseSecrets()...)
	}
	g.scrubber.SetSecrets(vals)
}

func (g *Gateway) restoreSessionCheckpointsLocked(src map[string][]persistedCheckpoint) {
	for sid, list := range src {
		if sid == "" || len(list) == 0 {
			continue
		}
		copied := make([]persistedCheckpoint, 0, len(list))
		for _, cp := range list {
			if cp.CheckpointID == "" {
				continue
			}
			if cp.SessionID == "" {
				cp.SessionID = sid
			}
			copied = append(copied, cp)
		}
		if len(copied) > 0 {
			g.sessionCheckpoints[sid] = copied
		}
	}
}

func (g *Gateway) snapshotSessionCheckpointsLocked() map[string][]persistedCheckpoint {
	if len(g.sessionCheckpoints) == 0 {
		return nil
	}
	out := make(map[string][]persistedCheckpoint, len(g.sessionCheckpoints))
	for sid, list := range g.sessionCheckpoints {
		if sid == "" || len(list) == 0 {
			continue
		}
		copied := append([]persistedCheckpoint(nil), list...)
		sort.Slice(copied, func(i, j int) bool {
			if copied[i].UserEventSeq != copied[j].UserEventSeq {
				return copied[i].UserEventSeq < copied[j].UserEventSeq
			}
			return copied[i].CheckpointID < copied[j].CheckpointID
		})
		out[sid] = copied
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (g *Gateway) snapshotOrchestrationState() ([]persistedProjectDAG, map[string][]persistedQueuedMessage, map[string][]persistedSubagentActivity) {
	if g.orch == nil {
		return nil, nil, nil
	}
	return encodePersistedDAGs(g.orch.ExportDAGSnapshots()),
		encodePersistedQueues(g.orch.ExportSessionQueues()),
		encodePersistedSubagents(g.orch.ExportSubagents())
}

func (g *Gateway) restoreOrchestrationState(
	dags []persistedProjectDAG,
	queues map[string][]persistedQueuedMessage,
	subagents map[string][]persistedSubagentActivity,
) {
	if g.orch == nil {
		return
	}
	if len(dags) > 0 {
		g.orch.ImportDAGSnapshots(decodePersistedDAGs(dags))
	}
	if len(queues) > 0 {
		g.orch.ImportSessionQueues(decodePersistedQueues(queues))
	}
	if len(subagents) > 0 {
		g.orch.ImportSubagents(decodePersistedSubagents(subagents))
	}
}

func encodePersistedDAGs(snaps []*clefpb.DagSnapshot) []persistedProjectDAG {
	if len(snaps) == 0 {
		return nil
	}
	out := make([]persistedProjectDAG, 0, len(snaps))
	for _, snap := range snaps {
		if snap == nil || snap.GetProjectId() == "" {
			continue
		}
		out = append(out, persistedProjectDAG{
			ProjectID: snap.GetProjectId(),
			Revision:  snap.GetRevision(),
			Tasks:     encodePersistedDagTasks(snap.GetTasks()),
			Gates:     encodePersistedDecisionGates(snap.GetGates()),
		})
	}
	return out
}

func encodePersistedDagTasks(tasks []*clefpb.DagTask) []persistedDagTask {
	out := make([]persistedDagTask, 0, len(tasks))
	for _, t := range tasks {
		if t == nil {
			continue
		}
		var proof *persistedDurableExitProof
		if ep := t.GetExitProof(); ep != nil {
			proof = &persistedDurableExitProof{
				ExitCode:         ep.GetExitCode(),
				OutputSHA256:     ep.GetOutputSha256(),
				FinishedAtUnixMs: ep.GetFinishedAtUnixMs(),
				Proven:           ep.GetProven(),
			}
		}
		out = append(out, persistedDagTask{
			ID:              t.GetId(),
			ProjectID:       t.GetProjectId(),
			Title:           t.GetTitle(),
			SessionID:       t.GetSessionId(),
			ToolID:          t.GetToolId(),
			DependsOn:       append([]string(nil), t.GetDependsOn()...),
			GateID:          t.GetGateId(),
			Status:          int32(t.GetStatus()),
			WorktreeDrifted: t.GetWorktreeDrifted(),
			BaseCommit:      t.GetBaseCommit(),
			ExitProof:       proof,
			UpdatedAt:       t.GetUpdatedAt(),
			Prompt:          t.GetPrompt(),
			UseWorktree:     t.GetUseWorktree(),
		})
	}
	return out
}

func encodePersistedDecisionGates(gates []*clefpb.DecisionGate) []persistedDecisionGate {
	out := make([]persistedDecisionGate, 0, len(gates))
	for _, gate := range gates {
		if gate == nil {
			continue
		}
		out = append(out, persistedDecisionGate{
			ID:         gate.GetId(),
			ProjectID:  gate.GetProjectId(),
			Title:      gate.GetTitle(),
			Prompt:     gate.GetPrompt(),
			Resolved:   gate.GetResolved(),
			Approved:   gate.GetApproved(),
			ResolvedBy: gate.GetResolvedBy(),
			ResolvedAt: gate.GetResolvedAt(),
		})
	}
	return out
}

func decodePersistedDAGs(items []persistedProjectDAG) []*clefpb.DagSnapshot {
	out := make([]*clefpb.DagSnapshot, 0, len(items))
	for _, item := range items {
		out = append(out, &clefpb.DagSnapshot{
			ProjectId: item.ProjectID,
			Revision:  item.Revision,
			Tasks:     decodePersistedDagTasks(item.Tasks),
			Gates:     decodePersistedDecisionGates(item.Gates),
		})
	}
	return out
}

func decodePersistedDagTasks(items []persistedDagTask) []*clefpb.DagTask {
	out := make([]*clefpb.DagTask, 0, len(items))
	for _, t := range items {
		var proof *clefpb.DurableExitProof
		if t.ExitProof != nil {
			proof = &clefpb.DurableExitProof{
				ExitCode:         t.ExitProof.ExitCode,
				OutputSha256:     t.ExitProof.OutputSHA256,
				FinishedAtUnixMs: t.ExitProof.FinishedAtUnixMs,
				Proven:           t.ExitProof.Proven,
			}
		}
		out = append(out, &clefpb.DagTask{
			Id:              t.ID,
			ProjectId:       t.ProjectID,
			Title:           t.Title,
			SessionId:       t.SessionID,
			ToolId:          t.ToolID,
			DependsOn:       append([]string(nil), t.DependsOn...),
			GateId:          t.GateID,
			Status:          clefpb.DagTaskStatus(t.Status),
			WorktreeDrifted: t.WorktreeDrifted,
			BaseCommit:      t.BaseCommit,
			ExitProof:       proof,
			UpdatedAt:       t.UpdatedAt,
			Prompt:          t.Prompt,
			UseWorktree:     t.UseWorktree,
		})
	}
	return out
}

func decodePersistedDecisionGates(items []persistedDecisionGate) []*clefpb.DecisionGate {
	out := make([]*clefpb.DecisionGate, 0, len(items))
	for _, gate := range items {
		out = append(out, &clefpb.DecisionGate{
			Id:         gate.ID,
			ProjectId:  gate.ProjectID,
			Title:      gate.Title,
			Prompt:     gate.Prompt,
			Resolved:   gate.Resolved,
			Approved:   gate.Approved,
			ResolvedBy: gate.ResolvedBy,
			ResolvedAt: gate.ResolvedAt,
		})
	}
	return out
}

func encodePersistedQueues(queues map[string][]*clefpb.QueuedMessage) map[string][]persistedQueuedMessage {
	if len(queues) == 0 {
		return nil
	}
	out := make(map[string][]persistedQueuedMessage, len(queues))
	for sid, items := range queues {
		if len(items) == 0 {
			continue
		}
		recs := make([]persistedQueuedMessage, 0, len(items))
		for _, item := range items {
			if item == nil {
				continue
			}
			recs = append(recs, persistedQueuedMessage{
				ID:          item.GetId(),
				SessionID:   item.GetSessionId(),
				Prompt:      item.GetPrompt(),
				Model:       item.GetModel(),
				Effort:      item.GetEffort(),
				Attachments: append([]string(nil), item.GetAttachments()...),
				Position:    item.GetPosition(),
				CreatedAt:   item.GetCreatedAt(),
			})
		}
		if len(recs) > 0 {
			out[sid] = recs
		}
	}
	return out
}

func decodePersistedQueues(queues map[string][]persistedQueuedMessage) map[string][]*clefpb.QueuedMessage {
	if len(queues) == 0 {
		return nil
	}
	out := make(map[string][]*clefpb.QueuedMessage, len(queues))
	for sid, items := range queues {
		msgs := make([]*clefpb.QueuedMessage, 0, len(items))
		for _, item := range items {
			msgs = append(msgs, &clefpb.QueuedMessage{
				Id:          item.ID,
				SessionId:   item.SessionID,
				Prompt:      item.Prompt,
				Model:       item.Model,
				Effort:      item.Effort,
				Attachments: append([]string(nil), item.Attachments...),
				Position:    item.Position,
				CreatedAt:   item.CreatedAt,
			})
		}
		if len(msgs) > 0 {
			out[sid] = msgs
		}
	}
	return out
}

func encodePersistedSubagents(src map[string][]*clefpb.SubagentActivity) map[string][]persistedSubagentActivity {
	if len(src) == 0 {
		return nil
	}
	out := make(map[string][]persistedSubagentActivity, len(src))
	for pid, list := range src {
		recs := encodeSubagentSlice(list)
		if len(recs) > 0 {
			out[pid] = recs
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func encodeSubagentSlice(list []*clefpb.SubagentActivity) []persistedSubagentActivity {
	recs := make([]persistedSubagentActivity, 0, len(list))
	for _, item := range list {
		if item == nil || item.GetId() == "" {
			continue
		}
		recs = append(recs, persistedSubagentActivity{
			ID:              item.GetId(),
			ParentSessionID: item.GetParentSessionId(),
			ChildSessionID:  item.GetChildSessionId(),
			Role:            item.GetRole(),
			ToolID:          item.GetToolId(),
			Model:           item.GetModel(),
			Status:          int32(item.GetStatus()),
			Summary:         item.GetSummary(),
			UpdatedAt:       item.GetUpdatedAt(),
			Prompt:          item.GetPrompt(),
			Output:          item.GetOutput(),
			StartedAtUnixMs: item.GetStartedAtUnixMs(),
			DurationMs:      item.GetDurationMs(),
			InputTokens:     item.GetInputTokens(),
			OutputTokens:    item.GetOutputTokens(),
			ToolCalls:       append([]string(nil), item.GetToolCalls()...),
		})
	}
	return recs
}

func decodePersistedSubagents(src map[string][]persistedSubagentActivity) map[string][]*clefpb.SubagentActivity {
	if len(src) == 0 {
		return nil
	}
	out := make(map[string][]*clefpb.SubagentActivity, len(src))
	for pid, list := range src {
		items := decodeSubagentSlice(list)
		if len(items) > 0 {
			out[pid] = items
		}
	}
	return out
}

func decodeSubagentSlice(list []persistedSubagentActivity) []*clefpb.SubagentActivity {
	items := make([]*clefpb.SubagentActivity, 0, len(list))
	for _, item := range list {
		if item.ID == "" {
			continue
		}
		items = append(items, &clefpb.SubagentActivity{
			Id:              item.ID,
			ParentSessionId: item.ParentSessionID,
			ChildSessionId:  item.ChildSessionID,
			Role:            item.Role,
			ToolId:          item.ToolID,
			Model:           item.Model,
			Status:          clefpb.SubagentStatus(item.Status),
			Summary:         item.Summary,
			UpdatedAt:       item.UpdatedAt,
			Prompt:          item.Prompt,
			Output:          item.Output,
			StartedAtUnixMs: item.StartedAtUnixMs,
			DurationMs:      item.DurationMs,
			InputTokens:     item.InputTokens,
			OutputTokens:    item.OutputTokens,
			ToolCalls:       append([]string(nil), item.ToolCalls...),
		})
	}
	return items
}
