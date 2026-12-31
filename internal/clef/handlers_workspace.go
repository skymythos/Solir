package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) registerWorkspaceHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_NAVIGATION_SETTINGS] = g.opNavigationSettings
	g.handlers[clefpb.ClefOp_CLEF_OP_CODE_NAVIGATION] = g.opCodeNavigation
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
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_RESOLVE_THREAD] = g.opResolveThread
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_INPUTS] = g.opProjectInputs
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACTS_LIST] = g.opProjectArtifactsList
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACT_READ] = g.opProjectArtifactRead
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_ARTIFACT_DELETE] = g.opProjectArtifactDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_PROFILES_LIST] = g.opProfilesList
	g.handlers[clefpb.ClefOp_CLEF_OP_PROFILES_UPSERT] = g.opProfilesUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_PROFILES_DELETE] = g.opProfilesDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_LIST] = g.opAutomationsList
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_UPSERT] = g.opAutomationsUpsert
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_DELETE] = g.opAutomationsDelete
	g.handlers[clefpb.ClefOp_CLEF_OP_AUTOMATIONS_RUN] = g.opAutomationsRun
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
	return snapshotMessages(g.projectsMeta)
}

func (g *Gateway) opProjectCreate(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.CreateProjectRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	isLocal := conn != nil && isLocalIPCTransport(conn.peer.Transport)
	if err := orchestration.ParseProjectOptions(&in, isLocal); err != nil {
		return nil, err
	}
	if in.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH {
		return g.createSSHProject(ctx, conn, &in)
	}
	dirs, err := g.verifiedProjectRoots(ctx, &in, isLocal)
	if err != nil {
		return nil, err
	}
	isGit, branch, head := projects.OpeningRevision(ctx, dirs[0], in.ManagedWorkspace)
	pbProj, mainSess := projection.ProjectPair(&in, dirs, g.currentPermissionMode(), isGit, branch, head)
	id := pbProj.Id
	if in.GetInspectOnly() {
		pbProj.Id = ""
		pbProj.MainSessionId = ""
		return pbProj, nil
	}
	g.createMu.Lock()
	defer g.createMu.Unlock()
	g.stateMu.RLock()
	found := projection.ExistingProject(g.projectsMeta, pbProj.Dir)
	g.stateMu.RUnlock()
	if found != nil {
		if in.InitialGoal != "" {
			return nil, fmt.Errorf("project already exists, edit its instructions in project settings")
		}
		return found, nil
	}
	if err := g.projects.InitializeGoal(id, pbProj.Dir, in.InitialGoal, in.ManagedWorkspace); err != nil {
		return nil, err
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

func (g *Gateway) grantProjectDirPaths(conn *peerConn, projectID string, dirs []string) {
	if g.cfg.Policy == nil || conn == nil || !isLocalIPCTransport(conn.peer.Transport) {
		return
	}
	for _, d := range dirs {
		if _, grantErr := g.cfg.Policy.GrantPath(sandbox.PathGrant{
			Path: d, Access: sandbox.AccessReadOnly, Scope: sandbox.ScopeProject, ProjectID: projectID,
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
	var removedSessions []*clefpb.Session
	g.stateMu.Lock()
	project := g.projectsMeta[pid]
	if pid == "" || project == nil {
		g.stateMu.Unlock()
		return nil, fmt.Errorf("project %q not found", pid)
	}
	if g.cfg.Policy != nil {
		if err := g.cfg.Policy.RevokeProject(pid); err != nil {
			g.stateMu.Unlock()
			return nil, err
		}
	}
	delete(g.projectsMeta, pid)
	for sid, sess := range g.sessionsMeta {
		if sess.GetProjectId() == pid {
			removedSessions = append(removedSessions, sess)
			delete(g.sessionsMeta, sid)
		}
	}
	g.stateMu.Unlock()
	return g.finishRemoval(ctx, removedSessions, project, "project_deleted"), nil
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
		proj = proto.CloneOf(orig)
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
		if s.GetProjectId() != projectID || s.GetArchived() || s.GetId() == g.projectsMeta[projectID].GetMainSessionId() {
			continue
		}
		candidates = append(candidates, s)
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

func clampInt32(v int) int32 {
	return projection.ClampIntToInt32(v)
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
		g.launchMu.Lock()
		defer g.launchMu.Unlock()
		g.stateMu.Lock()
		g.permissionMode = in.GetMode()
		g.stateMu.Unlock()
		g.savePersistedState()
	}
	return &clefpb.SetPermissionModeRequest{Mode: g.currentPermissionMode()}, nil
}

func privateProjectRoot(ctx context.Context, home, userHome string) ([]string, error) {
	if !filepath.IsAbs(home) {
		return nil, errors.New("local storage unavailable")
	}
	if err := sandbox.ValidateGrantPath(filepath.Join(home, "workspace"), userHome); err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(home, "workspace-")
	if err != nil {
		return nil, err
	}
	if err := sandbox.ValidateGrantPath(dir, userHome); err != nil {
		return nil, errors.Join(err, os.Remove(dir))
	}
	canonical, err := projects.SourceRoot(ctx, dir)
	if err != nil {
		return nil, errors.Join(err, os.Remove(dir))
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil || canonical != resolved {
		return nil, errors.Join(errors.New("private workspace cannot inherit a repository"), err, os.Remove(dir))
	}
	return []string{canonical}, nil
}

func (g *Gateway) verifiedProjectRoots(ctx context.Context, in *clefpb.CreateProjectRequest, isLocal bool) ([]string, error) {
	if in.ManagedWorkspace {
		return privateProjectRoot(ctx, g.cfg.SolirHome, g.cfg.UserHome)
	}
	dirs, err := projection.CleanDirectories(in.GetDir(), in.GetDirs(), g.cfg.UserHome)
	if err != nil {
		return nil, err
	}

	if !isLocal {
		if err := g.verifyRemoteProjectDirsAllowed(dirs); err != nil {
			return nil, err
		}
	}
	if len(dirs) != 1 {
		return nil, fmt.Errorf("choose one project root")
	}
	cleanDir, err := projects.SourceRoot(ctx, dirs[0])
	if err != nil {
		return nil, err
	}
	if err := sandbox.ValidateGrantPath(cleanDir, g.cfg.UserHome); err != nil {
		return nil, err
	}
	dirs[0] = cleanDir
	if !isLocal {
		if err := g.verifyRemoteProjectDirsAllowed(dirs); err != nil {
			return nil, err
		}
	}

	return dirs, nil
}

func (g *Gateway) opResolveThread(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ResolveThreadRequest
	sid, err := parseSessionRequest(req, &in)
	if err != nil {
		return nil, err
	}
	if err := g.commitResolution(sid, &in); err != nil {
		return nil, err
	}
	s := g.sessionSnapshot(sid)
	if s == nil {
		return nil, historyChanged()
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, s)
	return s, nil
}

func (g *Gateway) commitResolution(sid string, in *clefpb.ResolveThreadRequest) error {
	g.persistMu.Lock()
	defer g.persistMu.Unlock()
	payload := g.snapshotPersistPayload()
	g.stateMu.RLock()
	next := proto.CloneOf(g.sessionsMeta[sid])
	err := orchestration.ResolveThread(g.projectsMeta[in.ProjectId], g.sessionsMeta[in.ParentSessionId], next, g.runSnapshot(sid), in)
	g.stateMu.RUnlock()
	if err != nil {
		return err
	}
	if g.turnInProgress(sid) || !orchestration.StageResolution(payload.Sessions, next) {
		return historyChanged()
	}
	if err := g.writePersistedPayloadLocked(payload); err != nil {
		return err
	}
	g.stateMu.Lock()
	defer g.stateMu.Unlock()
	current := proto.CloneOf(g.sessionsMeta[sid])
	if current == nil {
		return historyChanged()
	}
	current.ThreadResolution = next.ThreadResolution
	g.sessionsMeta[sid] = current
	return nil
}
