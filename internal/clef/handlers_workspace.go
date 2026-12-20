package clef

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/localbrowser"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) registerWorkspaceHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_CREATE] = g.opProjectCreate
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_DELETE] = g.opProjectDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_SET_ARCHIVED] = g.opProjectSetArchived
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_LIST_THREADS] = g.opProjectListThreads
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_DIFF] = g.opProjectDiff
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES] = g.opProjectListFiles
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE] = g.opProjectReadFile
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE] = g.opProjectWriteFile
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_CREATE_DIR] = g.opProjectCreateDir
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_RENAME_PATH] = g.opProjectRenamePath
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_DELETE_PATH] = g.opProjectDeletePath
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_GET] = g.opProjectMemoryGet
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_MEMORY_SET] = g.opProjectMemorySet
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACTS_LIST] = g.opProjectArtifactsList
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACT_READ] = g.opProjectArtifactRead
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACT_DELETE] = g.opProjectArtifactDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_WORKSPACE_TAB_UPSERT] = g.opWorkspaceTabUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_WORKSPACE_TAB_CLOSE] = g.opWorkspaceTabClose
	g.handlers[clefpb.ClefOp_CLEF_OP_WORKSPACE_TAB_SELECT] = g.opWorkspaceTabSelect
	g.handlers[clefpb.ClefOp_CLEF_OP_WORKSPACE_TAB_REORDER] = g.opWorkspaceTabReorder
	g.handlers[clefpb.ClefOp_CLEF_OP_PROFILES_LIST] = g.opProfilesList
	g.handlers[clefpb.ClefOp_CLEF_OP_PROFILES_UPSERT] = g.opProfilesUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_PROFILES_DELETE] = g.opProfilesDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_LIST] = g.opAutomationsList
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT] = g.opAutomationsUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_DELETE] = g.opAutomationsDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_RUN] = g.opAutomationsRun
	g.handlers[clefpb.ClefOp_CLEF_OP_BROWSER_STATUS] = g.opBrowserStatus
	g.handlers[clefpb.ClefOp_CLEF_OP_BROWSER_ACTION] = g.opBrowserAction
	g.handlers[clefpb.ClefOp_CLEF_OP_BLOB_FETCH] = g.opBlobFetch
	g.handlers[clefpb.ClefOp_CLEF_OP_SETTINGS_SET_LOCALE] = g.opSettingsSetLocale
	g.handlers[clefpb.ClefOp_CLEF_OP_SETTINGS_SET_PERMISSION_MODE] = g.opSettingsSetPermissionMode
	g.registerGitPortsPRHandlers()
	g.registerCleanupHandlers()
}

func (g *Gateway) ProjectDir(projectID string) string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	if p := g.projectsMeta[projectID]; p != nil {
		return p.GetDir()
	}
	return ""
}

func (g *Gateway) listProjectsPB() []*clefpb.Project {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	out := make([]*clefpb.Project, 0, len(g.projectsMeta))
	for _, p := range g.projectsMeta {
		out = append(out, p)
	}
	return out
}

func (g *Gateway) opProjectCreate(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CreateProjectRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH {
		return g.createSSHProject(ctx, &in)
	}
	dirs, err := g.cleanValidatedProjectDirs(in.GetDir(), in.GetDirs())
	if err != nil {
		return nil, err
	}
	isLocal := conn != nil && isLocalIPCTransport(conn.peer.Transport)
	if !isLocal {
		if err := g.verifyRemoteProjectDirsAllowed(dirs); err != nil {
			return nil, err
		}
	}
	cleanDir := dirs[0]
	isGit, branch := projects.InspectRepo(ctx, cleanDir)
	var baseCommit string
	if isGit {
		baseCommit = projects.ResolveGitHead(ctx, cleanDir)
	}
	id := fmt.Sprintf("proj-%d", time.Now().UTC().UnixNano())
	name := strings.TrimSpace(in.GetName())
	if name == "" {
		name = filepath.Base(cleanDir)
	}
	coordTool := fallbackStr(in.GetCoordinatorTool(), "claude")
	nowStr := time.Now().UTC().Format(time.RFC3339)
	mainSess := &clefpb.Session{
		Id:               fmt.Sprintf("sess-%d", time.Now().UTC().UnixNano()+1),
		Title:            name,
		ProjectId:        id,
		Branch:           fallbackStr(branch, "main"),
		BaseCommit:       baseCommit,
		WorktreeMode:     "direct",
		SandboxProfileId: "default",
		ToolId:           coordTool,
		PermissionMode:   g.currentPermissionMode(),
		UpdatedAt:        nowStr,
	}
	pbProj := &clefpb.Project{
		Id: id, Name: name, Dir: cleanDir, Dirs: dirs,
		Branch: fallbackStr(branch, "main"), CoordinatorTool: coordTool,
		IsGitRepo: isGit, MainSessionId: mainSess.GetId(),
	}
	g.stateMu.Lock()
	g.projectsMeta[id] = pbProj
	g.sessionsMeta[mainSess.GetId()] = mainSess
	g.stateMu.Unlock()
	if isLocal {
		g.grantProjectDirPaths(conn, id, dirs)
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, mainSess.GetId(), mainSess)
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_PROJECT_UPDATED, "", pbProj)
	return pbProj, nil
}

func (g *Gateway) verifyRemoteProjectDirsAllowed(dirs []string) error {
	for _, d := range dirs {
		if g.cfg.Policy == nil || !g.cfg.Policy.IsPathWithinAllowedScope(d) {
			return &RemoteRPCError{
				Code:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
				Reason:  "ERR_NATIVE_HOST_REQUIRED",
				Domain:  DomainClef,
				I18NKey: "err.native_host_required",
				Detail:  "creating a project outside granted sandbox paths requires local native host",
			}
		}
	}
	return nil
}

func (g *Gateway) cleanValidatedProjectDirs(primary string, extra []string) ([]string, error) {
	candidates := append([]string{primary}, extra...)
	seen := make(map[string]struct{}, len(candidates))
	var out []string
	for _, raw := range candidates {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		clean := filepath.Clean(trimmed)
		if _, dup := seen[clean]; dup {
			continue
		}
		if err := sandbox.ValidateGrantPath(clean, g.cfg.UserHome); err != nil {
			return nil, err
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("at least one directory is required")
	}
	return out, nil
}

func (g *Gateway) grantProjectDirPaths(conn *peerConn, projectID string, dirs []string) {
	if g.cfg.Policy == nil || conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return
	}
	for _, d := range dirs {
		if _, grantErr := g.cfg.Policy.GrantPath(sandbox.PathGrant{
			Path: d, Access: sandbox.AccessReadWrite, Scope: sandbox.ScopeProject, ProjectID: projectID,
		}); grantErr != nil {
			slog.Debug("project path grant skipped", "projectId", projectID, "dir", d, "err", grantErr)
		}
	}
}

func (g *Gateway) opProjectDelete(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.DeleteProjectRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProjectId())
	repoDir := g.ProjectDir(pid)
	var removedSessions []*clefpb.Session
	g.stateMu.Lock()
	delete(g.projectsMeta, pid)
	for sid, sess := range g.sessionsMeta {
		if sess.GetProjectId() == pid {
			removedSessions = append(removedSessions, sess)
			delete(g.sessionsMeta, sid)
		}
	}
	g.stateMu.Unlock()
	for _, sess := range removedSessions {
		g.cleanupDeletedProjectSession(ctx, sess, repoDir)
	}
	if g.cfg.Projects != nil {
		if closeErr := g.cfg.Projects.CloseProject(pid); closeErr != nil {
			slog.Debug("close deleted project skipped", "projectId", pid, "err", closeErr)
		}
	}
	g.savePersistedState()
	return &clefpb.Project{Id: pid, Archived: true}, nil
}

func (g *Gateway) cleanupDeletedProjectSession(ctx context.Context, sess *clefpb.Session, repoDir string) {
	if g.cfg.Loop != nil {
		g.cfg.Loop.StopSession(sess.GetId())
	}
	g.cleanupSessionWorktree(ctx, sess, repoDir)
}

func (g *Gateway) opProjectSetArchived(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetProjectArchivedRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProjectId())
	if pid == "" {
		return nil, fmt.Errorf("project_id is required")
	}
	g.stateMu.Lock()
	orig, ok := g.projectsMeta[pid]
	var proj *clefpb.Project
	if ok {
		proj = proto.Clone(orig).(*clefpb.Project)
		proj.Archived = in.GetArchived()
		g.projectsMeta[pid] = proj
	}
	g.stateMu.Unlock()
	if !ok {
		return nil, fmt.Errorf("project %q not found", pid)
	}
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_PROJECT_UPDATED, "", proj)
	return proj, nil
}

func (g *Gateway) workspaceTabsStatePB() *clefpb.WorkspaceTabsState {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	tabs := make([]*clefpb.WorkspaceTab, 0, len(g.workspaceTabs))
	for _, t := range g.workspaceTabs {
		tabs = append(tabs, proto.Clone(t).(*clefpb.WorkspaceTab))
	}
	return &clefpb.WorkspaceTabsState{
		Tabs:        tabs,
		ActiveTabId: g.activeWorkspaceTabID,
		LayoutMode:  normalizeWorkspaceLayoutMode(g.workspaceLayoutMode),
	}
}

func parseWorkspaceLayoutMode(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return "", nil
	}
	switch trimmed {
	case "chat", "split", "full":
		return trimmed, nil
	default:
		return "", fmt.Errorf("invalid layout_mode %q", raw)
	}
}

func normalizeWorkspaceLayoutMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "split":
		return "split"
	case "full":
		return "full"
	default:
		return "chat"
	}
}

func (g *Gateway) opWorkspaceTabUpsert(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.UpsertWorkspaceTabRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	layoutMode, err := parseWorkspaceLayoutMode(in.GetLayoutMode())
	if err != nil {
		return nil, err
	}
	tab := in.GetTab()
	if tab == nil && layoutMode != "" {
		g.stateMu.Lock()
		g.workspaceLayoutMode = layoutMode
		g.stateMu.Unlock()
		return g.persistAndPublishWorkspaceTabs(), nil
	}
	if tab == nil || strings.TrimSpace(tab.GetId()) == "" {
		return nil, fmt.Errorf("tab id is required")
	}
	cleanTab := proto.Clone(tab).(*clefpb.WorkspaceTab)
	cleanTab.Id = strings.TrimSpace(cleanTab.GetId())
	cleanTab.OpenerTabId = strings.TrimSpace(cleanTab.GetOpenerTabId())
	g.stateMu.Lock()
	g.upsertWorkspaceTabLocked(cleanTab, in.GetActivate())
	if layoutMode != "" {
		g.workspaceLayoutMode = layoutMode
	}
	g.stateMu.Unlock()
	return g.persistAndPublishWorkspaceTabs(), nil
}

func (g *Gateway) persistAndPublishWorkspaceTabs() *clefpb.WorkspaceTabsState {
	g.savePersistedState()
	out := g.workspaceTabsStatePB()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_WORKSPACE_TABS_UPDATED, "", out)
	return out
}

func (g *Gateway) upsertWorkspaceTabLocked(tab *clefpb.WorkspaceTab, activate bool) {
	replaced := false
	for i, existing := range g.workspaceTabs {
		if existing.GetId() == tab.GetId() {
			tab.Order = clampInt32(i)
			g.workspaceTabs[i] = tab
			replaced = true
			break
		}
	}
	if !replaced {
		tab.Order = clampInt32(len(g.workspaceTabs))
		g.workspaceTabs = append(g.workspaceTabs, tab)
	}
	if activate || g.activeWorkspaceTabID == "" {
		g.activeWorkspaceTabID = tab.GetId()
	}
}

func (g *Gateway) opWorkspaceTabClose(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CloseWorkspaceTabRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	tid := strings.TrimSpace(in.GetTabId())
	if tid == "" {
		return nil, fmt.Errorf("tab_id is required")
	}
	g.stateMu.Lock()
	kept := make([]*clefpb.WorkspaceTab, 0, len(g.workspaceTabs))
	for _, t := range g.workspaceTabs {
		if t.GetId() == tid {
			continue
		}
		t.Order = clampInt32(len(kept))
		kept = append(kept, t)
	}
	g.workspaceTabs = kept
	if g.activeWorkspaceTabID == tid {
		g.activeWorkspaceTabID = ""
		if len(kept) > 0 {
			g.activeWorkspaceTabID = kept[len(kept)-1].GetId()
		}
	}
	g.stateMu.Unlock()
	g.savePersistedState()
	out := g.workspaceTabsStatePB()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_WORKSPACE_TABS_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opWorkspaceTabSelect(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SelectWorkspaceTabRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	layoutMode, err := parseWorkspaceLayoutMode(in.GetLayoutMode())
	if err != nil {
		return nil, err
	}
	tid := strings.TrimSpace(in.GetTabId())
	if tid == "" && layoutMode != "" {
		g.stateMu.Lock()
		g.workspaceLayoutMode = layoutMode
		g.stateMu.Unlock()
		return g.persistAndPublishWorkspaceTabs(), nil
	}
	if tid == "" {
		return nil, fmt.Errorf("tab_id is required")
	}
	g.stateMu.Lock()
	found := false
	for _, t := range g.workspaceTabs {
		if t.GetId() == tid {
			g.activeWorkspaceTabID = tid
			found = true
			break
		}
	}
	if found && layoutMode != "" {
		g.workspaceLayoutMode = layoutMode
	}
	g.stateMu.Unlock()
	if !found {
		return nil, fmt.Errorf("workspace tab %q not found", tid)
	}
	return g.persistAndPublishWorkspaceTabs(), nil
}

func (g *Gateway) opWorkspaceTabReorder(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ReorderWorkspaceTabsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	g.stateMu.Lock()
	g.reorderWorkspaceTabsLocked(in.GetTabIds())
	g.stateMu.Unlock()
	g.savePersistedState()
	out := g.workspaceTabsStatePB()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_WORKSPACE, clefpb.SyncDeltaOp_SYNC_DELTA_OP_WORKSPACE_TABS_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) reorderWorkspaceTabsLocked(orderIDs []string) {
	byID := make(map[string]*clefpb.WorkspaceTab, len(g.workspaceTabs))
	for _, t := range g.workspaceTabs {
		byID[t.GetId()] = t
	}
	reordered := make([]*clefpb.WorkspaceTab, 0, len(g.workspaceTabs))
	seen := make(map[string]struct{}, len(g.workspaceTabs))
	for _, rawID := range orderIDs {
		id := strings.TrimSpace(rawID)
		tab, ok := byID[id]
		if !ok {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		tab.Order = clampInt32(len(reordered))
		reordered = append(reordered, tab)
	}
	for _, t := range g.workspaceTabs {
		if _, ok := seen[t.GetId()]; ok {
			continue
		}
		t.Order = clampInt32(len(reordered))
		reordered = append(reordered, t)
	}
	g.workspaceTabs = reordered
}

func (g *Gateway) opProjectListThreads(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ListThreadsRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProjectId())
	if pid == "" {
		return &clefpb.ListThreadsResponse{ProjectId: pid}, nil
	}
	if proj, ok := g.isRemoteProject(pid); ok {
		return &clefpb.ListThreadsResponse{ProjectId: pid, Threads: g.listRemoteProjectThreads(ctx, proj)}, nil
	}
	threads := g.collectSessionThreads(ctx, pid)
	return &clefpb.ListThreadsResponse{ProjectId: pid, Threads: threads}, nil
}

func (g *Gateway) collectSessionThreads(ctx context.Context, projectID string) []*clefpb.SessionThread {
	g.stateMu.RLock()
	var candidates []*clefpb.Session
	for _, s := range g.sessionsMeta {
		if s.GetProjectId() != projectID || s.GetArchived() {
			continue
		}
		if s.GetParentSessionId() != "" || s.GetWorktreeMode() == "worktree" {
			candidates = append(candidates, s)
		}
	}
	g.stateMu.RUnlock()

	threads := make([]*clefpb.SessionThread, 0, len(candidates))
	for _, s := range candidates {
		threads = append(threads, g.buildSessionThreadSummary(ctx, s))
	}
	return threads
}

func (g *Gateway) buildSessionThreadSummary(ctx context.Context, s *clefpb.Session) *clefpb.SessionThread {
	var diffSummary string
	var diffFiles []projects.DiffFile
	if wt := strings.TrimSpace(s.GetWorktreePath()); wt != "" {
		diffSummary, diffFiles = projects.CollectWorktreeDiff(ctx, wt, s.GetBaseCommit())
	}
	added, deleted := sumDiffCounts(diffFiles)
	mode := s.GetWorktreeMode()
	if mode == "" {
		mode = "direct"
	}
	return &clefpb.SessionThread{
		Id:            s.GetId(),
		Title:         s.GetTitle(),
		Cli:           s.GetToolId(),
		Model:         s.GetModel(),
		Effort:        s.GetEffort(),
		WorktreePath:  s.GetWorktreePath(),
		WorktreeMode:  mode,
		Branch:        s.GetBranch(),
		Status:        g.sessionStatus(s.GetId()),
		DiffSummary:   diffSummary,
		DiffFileCount: clampInt32(len(diffFiles)),
		Added:         clampInt32(added),
		Deleted:       clampInt32(deleted),
		UpdatedAt:     s.GetUpdatedAt(),
	}
}

func sumDiffCounts(files []projects.DiffFile) (added, deleted int) {
	for _, f := range files {
		added += f.Added
		deleted += f.Deleted
	}
	return added, deleted
}

func (g *Gateway) opProjectDiff(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ProjectDiffRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProjectId())
	sid := strings.TrimSpace(in.GetSessionId())
	if hostID := g.sshHostForWorkspace(pid, sid); hostID != "" {
		var resp clefpb.ProjectDiffResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &in, &resp); err != nil {
			return nil, err
		}
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_DIFFS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DIFF_UPDATED, sid, &resp)
		return &resp, nil
	}
	rawFiles, err := g.collectProjectDiffFiles(ctx, pid, sid)
	if err != nil {
		return nil, err
	}
	files := make([]*clefpb.DiffFile, 0, len(rawFiles))
	for _, f := range rawFiles {
		files = append(files, &clefpb.DiffFile{
			Path: f.Path, Added: clampInt32(f.Added), Deleted: clampInt32(f.Deleted), Patch: g.scrubber.ScrubString(f.Patch),
		})
	}
	resp := &clefpb.ProjectDiffResponse{ProjectId: pid, Files: files}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_DIFFS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DIFF_UPDATED, sid, resp)
	return resp, nil
}

func (g *Gateway) collectProjectDiffFiles(ctx context.Context, projectID, sessionID string) ([]projects.DiffFile, error) {
	dir := g.resolveDiffWorkDir(projectID, sessionID)
	if dir == "" {
		return nil, nil
	}
	var baseCommit string
	if sessionID != "" {
		if sess := g.sessionSnapshot(sessionID); sess != nil && strings.TrimSpace(sess.GetWorktreePath()) != "" {
			baseCommit = sess.GetBaseCommit()
		}
	}
	_, files := projects.CollectWorktreeDiff(ctx, dir, baseCommit)
	return files, nil
}

func (g *Gateway) resolveDiffWorkDir(projectID, sessionID string) string {
	if sessionID != "" {
		if sess := g.sessionSnapshot(sessionID); sess != nil && strings.TrimSpace(sess.GetWorktreePath()) != "" {
			return strings.TrimSpace(sess.GetWorktreePath())
		}
	}
	if projectID == "" {
		return ""
	}
	return g.ProjectDir(projectID)
}

func clampInt32(v int) int32 {
	if v > math.MaxInt32 {
		return math.MaxInt32
	}
	if v < math.MinInt32 {
		return math.MinInt32
	}
	return int32(v)
}

func (g *Gateway) opProjectListFiles(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ListFilesRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		var resp clefpb.ListFilesResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	if g.cfg.Projects == nil {
		return &clefpb.ListFilesResponse{}, nil
	}
	entries, _, _, err := g.cfg.Projects.ListWorkspaceFiles(in.GetProjectId(), "project", "")
	if err != nil {
		return nil, err
	}
	nodes := make([]*clefpb.FileNode, 0, len(entries))
	for _, entry := range entries {
		nodes = append(nodes, &clefpb.FileNode{
			Path: entry.Path, Name: entry.Name, IsDir: entry.Kind == "directory", Size: entry.Size, Language: filepath.Ext(entry.Name),
		})
	}
	return &clefpb.ListFilesResponse{Files: nodes}, nil
}

const (
	maxTextFileReadBytes   int64 = 1 << 20
	maxBinaryFileReadBytes int64 = 8 << 20
)

func (g *Gateway) opProjectReadFile(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ReadFileRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		var resp clefpb.ReadFileResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	if g.cfg.Projects == nil {
		return nil, fmt.Errorf("projects manager unavailable")
	}
	relPath := strings.TrimSpace(in.GetRelPath())
	if relPath == "" {
		return nil, fmt.Errorf("rel_path is required")
	}
	f, meta, err := g.cfg.Projects.OpenWorkspaceFileForRaw(in.GetProjectId(), "project", "", relPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	if meta.Path != filepath.ToSlash(filepath.Clean(relPath)) {
		return nil, fmt.Errorf("unsupported file type")
	}
	if meta.Text {
		data, truncated, readErr := readBoundedFileBytes(f, meta.Size, maxTextFileReadBytes)
		if readErr != nil {
			return nil, readErr
		}
		return &clefpb.ReadFileResponse{
			RelPath:   meta.Path,
			Content:   g.scrubber.ScrubString(string(data)),
			Revision:  meta.Revision,
			MediaType: meta.MediaType,
			IsBinary:  false,
			TotalSize: meta.Size,
			Truncated: truncated,
		}, nil
	}
	data, truncated, readErr := readBoundedFileBytes(f, meta.Size, maxBinaryFileReadBytes)
	if readErr != nil {
		return nil, readErr
	}
	return &clefpb.ReadFileResponse{
		RelPath:   meta.Path,
		Revision:  meta.Revision,
		MediaType: meta.MediaType,
		IsBinary:  true,
		RawBytes:  data,
		TotalSize: meta.Size,
		Truncated: truncated,
	}, nil
}

func readBoundedFileBytes(r io.Reader, totalSize, limit int64) ([]byte, bool, error) {
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, false, err
	}
	truncated := totalSize > limit
	if int64(len(data)) > limit {
		data = data[:limit]
		truncated = true
	}
	return data, truncated, nil
}

func (g *Gateway) opProjectCreateDir(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "creating workspace directories requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.ProjectCreateDirRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Projects == nil {
		return nil, fmt.Errorf("projects manager unavailable")
	}
	entry, err := g.cfg.Projects.CreateWorkspaceDir(in.GetProjectId(), "project", "", in.GetRelPath())
	if err != nil {
		return nil, err
	}
	return &clefpb.ProjectPathMutationResponse{Ok: true, RelPath: entry.Path}, nil
}

func (g *Gateway) opProjectRenamePath(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "renaming workspace paths requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.ProjectRenamePathRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Projects == nil {
		return nil, fmt.Errorf("projects manager unavailable")
	}
	entry, err := g.cfg.Projects.RenameWorkspacePath(in.GetProjectId(), "project", "", in.GetOldPath(), in.GetNewPath())
	if err != nil {
		return nil, err
	}
	return &clefpb.ProjectPathMutationResponse{Ok: true, RelPath: entry.Path}, nil
}

func (g *Gateway) opProjectDeletePath(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "deleting workspace paths requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.ProjectDeletePathRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Projects == nil {
		return nil, fmt.Errorf("projects manager unavailable")
	}
	relPath := strings.TrimSpace(in.GetRelPath())
	if err := g.cfg.Projects.DeleteWorkspacePath(in.GetProjectId(), "project", "", relPath); err != nil {
		return nil, err
	}
	return &clefpb.ProjectPathMutationResponse{Ok: true, RelPath: relPath}, nil
}

func (g *Gateway) opProjectWriteFile(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.WriteFileRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		var resp clefpb.WriteFileResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	if g.cfg.Projects == nil {
		return nil, fmt.Errorf("projects manager unavailable")
	}
	meta, err := g.cfg.Projects.WriteWorkspaceFile(in.GetProjectId(), "project", "", in.GetRelPath(), []byte(in.GetContent()), in.GetExpectedRevision())
	if err != nil {
		return nil, err
	}
	return &clefpb.WriteFileResponse{Revision: meta.Revision}, nil
}

func (g *Gateway) opBrowserStatus(ctx context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
	if g.cfg.Browser == nil {
		return &clefpb.BrowserStatus{Connected: false}, nil
	}
	st := g.cfg.Browser.Status(ctx)
	activeURL, pageTitle := "", ""
	if len(st.Tabs) > 0 {
		activeURL = st.Tabs[0].URL
		pageTitle = st.Tabs[0].Title
	}
	return &clefpb.BrowserStatus{
		Connected:   st.EmbeddedConnected || st.AttachAvailable || st.IsolatedRunning,
		BrowserName: st.Mode,
		ActiveUrl:   activeURL,
		PageTitle:   pageTitle,
	}, nil
}

func (g *Gateway) opBrowserAction(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "browser actions require local native host"); err != nil {
		return nil, err
	}
	var in clefpb.BrowserActionRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if strings.EqualFold(strings.TrimSpace(in.GetAction()), "navigate") {
		if err := g.validateBrowserNavigateTarget(in.GetTarget()); err != nil {
			return nil, err
		}
	}
	if g.cfg.Browser == nil {
		return nil, fmt.Errorf("browser manager unavailable")
	}
	res, err := g.cfg.Browser.ExecuteManual(ctx, "", localbrowser.ActionInput{
		Action: in.GetAction(), URL: in.GetTarget(), Text: in.GetValue(),
	})
	if err != nil {
		return nil, err
	}
	return &clefpb.BrowserActionResponse{Ok: res.Error == "", Detail: res.Title}, nil
}

func (g *Gateway) validateBrowserNavigateTarget(rawTarget string) error {
	trimmed := strings.TrimSpace(rawTarget)
	if trimmed == "" {
		return browserTargetBlockedError("navigate target url is required")
	}
	err := sandbox.ValidatePublicURL(trimmed)
	if err == nil {
		return nil
	}
	if g.isExplicitlyAllowedLoopbackURL(trimmed) {
		return nil
	}
	return browserTargetBlockedError(err.Error())
}

func (g *Gateway) isExplicitlyAllowedLoopbackURL(rawTarget string) bool {
	if g.cfg.Policy == nil {
		return false
	}
	parsed, err := url.Parse(rawTarget)
	if err != nil || parsed.User != nil {
		return false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return false
	}
	return g.cfg.Policy.HasExplicitLoopbackGrant(parsed.Hostname(), "")
}

func browserTargetBlockedError(detail string) error {
	return &RemoteRPCError{
		Code:    clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
		Reason:  "BROWSER_TARGET_BLOCKED",
		Domain:  DomainClef,
		I18NKey: "err.permission_denied",
		Detail:  detail,
	}
}

func (g *Gateway) opBlobFetch(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.BlobFetchRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if g.cfg.Sessions == nil {
		return nil, fmt.Errorf("sessionlog unavailable")
	}
	data, err := g.cfg.Sessions.ReadAttachment(in.GetSessionId(), in.GetSha256())
	if err != nil {
		return nil, err
	}
	chunk, err := bus.EncodeBinaryChunk(in.GetSha256(), g.scrubber.ScrubBytes(data))
	if err != nil {
		return nil, err
	}
	if err := conn.sendFrame(bus.FrameKindBlobChunk, chunk); err != nil {
		return nil, err
	}
	return &clefpb.BlobFetchResponse{
		Sha256:     in.GetSha256(),
		TotalBytes: uint64(len(data)),
		MimeType:   "application/octet-stream",
	}, nil
}

func (g *Gateway) opSettingsSetLocale(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.LocaleSettings
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	g.stateMu.Lock()
	if in.GetPrefSeq() >= g.localePrefSeq && in.GetLocale() != "" {
		g.locale = in.GetLocale()
		g.localePrefSeq = in.GetPrefSeq()
	}
	out := &clefpb.LocaleSettings{Locale: g.locale, PrefSeq: g.localePrefSeq}
	g.stateMu.Unlock()
	g.savePersistedState()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SETTINGS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_LOCALE_UPDATED, "", out)
	return out, nil
}

func (g *Gateway) opSettingsSetPermissionMode(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.SetPermissionModeRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.GetMode() != clefpb.PermissionMode_PERMISSION_MODE_UNSPECIFIED {
		g.stateMu.Lock()
		g.permissionMode = in.GetMode()
		g.stateMu.Unlock()
		g.savePersistedState()
	}
	return &clefpb.SetPermissionModeRequest{Mode: g.currentPermissionMode()}, nil
}
