package clef

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"math"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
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
	if in.GetExecutionEnv() == clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH {
		return g.createSSHProject(ctx, conn, &in)
	}
	isLocal := conn != nil && isLocalIPCTransport(conn.peer.Transport)
	dirs, err := g.verifiedProjectRoots(ctx, &in, isLocal)
	if err != nil {
		return nil, err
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
		Branch:           branch,
		BaseCommit:       baseCommit,
		WorktreeMode:     "direct",
		SandboxProfileId: "default",
		ToolId:           coordTool,
		PermissionMode:   g.currentPermissionMode(),
		UpdatedAt:        nowStr,
	}
	pbProj := &clefpb.Project{
		Id: id, Name: name, Dir: cleanDir, Dirs: dirs,
		Branch: branch, CoordinatorTool: coordTool,
		IsGitRepo: isGit, MainSessionId: mainSess.GetId(),
	}
	if in.GetInspectOnly() {
		pbProj.Id = ""
		pbProj.MainSessionId = ""
		return pbProj, nil
	}
	g.stateMu.Lock()
	for _, existing := range g.projectsMeta {
		if existing.GetDir() == cleanDir && existing.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_REMOTE {
			found := proto.CloneOf(existing)
			g.stateMu.Unlock()
			return found, nil
		}
	}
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

func (g *Gateway) opProjectDiff(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ProjectDiffRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := strings.TrimSpace(in.GetProjectId())
	sid := strings.TrimSpace(in.GetSessionId())
	if isRepositoryReview(&in) {
		return g.repositoryReview(ctx, conn, &in)
	}
	if isTurnReview(&in) {
		return g.turnReview(ctx, conn, &in)
	}
	if in.GetPreviewPath() != "" {
		return g.projectReviewMedia(ctx, conn, pid, sid, &in)
	}
	if err := checkDiffSource(&in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForWorkspace(pid, sid); hostID != "" {
		var resp clefpb.ProjectDiffResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &in, &resp); err != nil {
			return nil, err
		}
		resp.ReviewRevision, resp.ReviewStatus = "", nil
		return g.finishProjectDiff(sid, in.GetSource(), &resp)
	}
	before := g.reviewForDiff(ctx, conn, &in)
	rawFiles, err := g.readProjectChanges(ctx, pid, sid, &in)
	if err != nil {
		return nil, err
	}
	resp := &clefpb.ProjectDiffResponse{ProjectId: pid, Files: g.reviewFiles(rawFiles), Source: in.GetSource()}
	if before.Revision != "" && before.Revision == g.reviewForDiff(ctx, conn, &in).Revision {
		resp.ReviewRevision = before.Revision
		resp.ReviewStatus = gitStatusToPB(before.Status)
	}
	return g.finishProjectDiff(sid, in.GetSource(), resp)
}

func isRepositoryReview(in *clefpb.ProjectDiffRequest) bool {
	return in.GetRootKey() != "" || in.GetCommitSha() != "" || in.GetSource() == "commit"
}

func checkDiffSource(in *clefpb.ProjectDiffRequest) error {
	if in.GetContextPath() != "" && !in.GetFullContext() {
		return fmt.Errorf("full context is required for a file expansion")
	}
	if in.GetSource() == "" && (in.GetBaseBranch() != "" || in.GetIgnoreWhitespace() || in.GetFullContext()) {
		return fmt.Errorf("a review source is required")
	}
	return nil
}

func (g *Gateway) finishProjectDiff(sid, source string, resp *clefpb.ProjectDiffResponse) (proto.Message, error) {
	if resp.GetSource() != source {
		return nil, fmt.Errorf("review source unavailable on this host")
	}
	if source == "" {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_DIFFS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DIFF_UPDATED, sid, resp)
	}
	return resp, nil
}

func (g *Gateway) collectProjectDiffFiles(ctx context.Context, projectID, sessionID string) ([]projects.DiffFile, error) {
	return g.readProjectChanges(ctx, projectID, sessionID, nil)
}

func (g *Gateway) readProjectChanges(ctx context.Context, projectID, sessionID string, in *clefpb.ProjectDiffRequest) ([]projects.DiffFile, error) {
	dir, err := g.resolveSessionDir(projectID, sessionID)
	if err != nil {
		return nil, err
	}
	files, err := readChanges(ctx, dir, g.reviewBaseCommit(sessionID), in)
	if err == nil && in != nil && in.GetContextPath() == "" {
		projects.MarkGeneratedChanges(ctx, dir, files)
	}
	return files, err
}

func (g *Gateway) reviewBaseCommit(sessionID string) string {
	if sessionID == "" {
		return ""
	}
	sess := g.sessionSnapshot(sessionID)
	if sess == nil || strings.TrimSpace(sess.GetWorktreePath()) == "" {
		return ""
	}
	return sess.GetBaseCommit()
}

func (g *Gateway) projectReviewMedia(ctx context.Context, conn *peerConn, pid, sid string, in *clefpb.ProjectDiffRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "previewing change media requires local native host"); err != nil {
		return nil, err
	}
	if in.GetContextPath() != "" || in.GetFullContext() || in.GetIgnoreWhitespace() || g.sshHostForWorkspace(pid, sid) != "" {
		return nil, fmt.Errorf("media comparison is unavailable for this selection")
	}
	dir, err := g.resolveSessionDir(pid, sid)
	if err != nil {
		return nil, err
	}
	opts := projects.ReviewOptions{Source: in.GetSource(), BaseBranch: in.GetBaseBranch()}
	preview, err := projects.ReviewFileMedia(ctx, dir, g.reviewBaseCommit(sid), in.GetPreviewPath(), opts)
	if err != nil {
		return nil, err
	}
	return &clefpb.ProjectDiffResponse{ProjectId: pid, Source: opts.Source, Preview: &clefpb.ReviewMedia{
		Path: in.GetPreviewPath(), MediaType: preview.MediaType, Before: preview.Before, After: preview.After,
	}}, nil
}

func readChanges(ctx context.Context, dir, baseCommit string, in *clefpb.ProjectDiffRequest) ([]projects.DiffFile, error) {
	if in.GetSource() != "" {
		return projects.ReviewChanges(ctx, dir, baseCommit, projects.ReviewOptions{Source: in.GetSource(), BaseBranch: in.GetBaseBranch(), IgnoreWhitespace: in.GetIgnoreWhitespace(), FullContext: in.GetFullContext(), ContextPath: in.GetContextPath()})
	}
	_, files := projects.CollectWorktreeDiff(ctx, dir, baseCommit)
	return files, nil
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

func (g *Gateway) opProjectListFiles(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ListFilesRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if in.RootKey != "" && (!in.DirectChildren || in.ContentQuery != nil || g.sshHostForProject(in.ProjectId) != "") {
		return nil, protectedReview()
	}
	if in.GetContentQuery() != nil {
		return g.searchProjectFiles(ctx, conn, &in)
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		var resp clefpb.ListFilesResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	scoped := in.GetDirectChildren() || in.GetFilter() != ""
	reader, err := g.fileReader(conn, in.ProjectId, in.SessionId, in.RootKey)
	if err != nil {
		return nil, err
	}
	entries, truncated, err := listProjectTree(ctx, reader, &in, scoped)
	if err != nil {
		return nil, err
	}
	return &clefpb.ListFilesResponse{Files: projectTreeNodes(entries), Truncated: truncated, Scoped: scoped, RootKey: in.RootKey}, nil
}

func projectTreeNodes(entries []projects.SessionFileEntry) []*clefpb.FileNode {
	nodes := make([]*clefpb.FileNode, 0, len(entries))
	for _, entry := range entries {
		nodes = append(nodes, &clefpb.FileNode{
			Path: entry.Path, Name: entry.Name, IsDir: entry.Kind == "directory", Size: entry.Size, Language: filepath.Ext(entry.Name),
		})
	}
	return nodes
}

func listProjectTree(ctx context.Context, reader *projects.Manager, in *clefpb.ListFilesRequest, scoped bool) ([]projects.SessionFileEntry, bool, error) {
	if scoped {
		return reader.BrowseProjectFiles(ctx, in.GetProjectId(), in.GetSessionId(), projects.ProjectTreeQuery{
			Directory: in.GetRelPath(), Filter: in.GetFilter(), DirectChildren: in.GetDirectChildren(),
		})
	}
	entries, truncated, _, err := reader.ListWorkspaceFiles(in.GetProjectId(), "project", in.GetSessionId())
	return entries, truncated, err
}

const (
	maxTextFileReadBytes   int64 = 1 << 20
	maxBinaryFileReadBytes int64 = 8 << 20
)

func (g *Gateway) opProjectReadFile(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ReadFileRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		if in.GetRootKey() != "" {
			return nil, protectedReview()
		}
		var resp clefpb.ReadFileResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	relPath := strings.TrimSpace(in.GetRelPath())
	if relPath == "" {
		return nil, fmt.Errorf("rel_path is required")
	}
	if in.RootKey != "" && in.IncludeAttribution {
		return nil, protectedReview()
	}
	reader, err := g.fileReader(conn, in.ProjectId, in.SessionId, in.RootKey)
	if err != nil {
		return nil, err
	}
	return g.readProjectDocument(ctx, reader, &in, relPath)
}

func (g *Gateway) readProjectDocument(ctx context.Context, reader *projects.Manager, in *clefpb.ReadFileRequest, relPath string) (*clefpb.ReadFileResponse, error) {
	f, meta, err := reader.OpenWorkspaceFileForRaw(in.GetProjectId(), "project", in.GetSessionId(), relPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	if meta.Path != filepath.ToSlash(filepath.Clean(relPath)) {
		return nil, fmt.Errorf("unsupported file type")
	}
	if meta.Text {
		result, err := g.readPreviewDocument(ctx, in, meta, f)
		if err != nil {
			return nil, err
		}
		result.RootKey = in.RootKey
		return result, nil
	}
	data, truncated, readErr := readBoundedFileBytes(f, meta.Size, maxBinaryFileReadBytes)
	if readErr != nil {
		return nil, readErr
	}
	result := &clefpb.ReadFileResponse{RootKey: in.RootKey,
		RelPath:   meta.Path,
		Revision:  meta.Revision,
		MediaType: meta.MediaType,
		IsBinary:  true,
		RawBytes:  data,
		TotalSize: meta.Size,
		Truncated: truncated,
	}
	if in.GetIncludeDocument() {
		g.officePreview(ctx, result)
	}
	return result, nil
}

func (g *Gateway) readPreviewDocument(ctx context.Context, in *clefpb.ReadFileRequest, meta projects.SessionFileEntry, f io.Reader) (*clefpb.ReadFileResponse, error) {
	data, truncated, readErr := readBoundedFileBytes(f, meta.Size, maxTextFileReadBytes)
	if readErr != nil {
		return nil, readErr
	}
	if in.GetIncludeAttribution() {
		if truncated {
			return nil, fmt.Errorf("attribution unavailable for truncated files")
		}
		return g.readFileAttribution(ctx, in, meta.Revision, data)
	}
	raw := string(data)
	content := g.scrubber.ScrubString(strings.ToValidUTF8(raw, "\uFFFD"))
	return &clefpb.ReadFileResponse{
		RelPath:   meta.Path,
		Content:   content,
		Redacted:  content != raw,
		Revision:  meta.Revision,
		MediaType: meta.MediaType,
		IsBinary:  false,
		TotalSize: meta.Size,
		Truncated: truncated,
	}, nil
}

func (g *Gateway) readFileAttribution(ctx context.Context, in *clefpb.ReadFileRequest, revision string, contents []byte) (*clefpb.ReadFileResponse, error) {
	dir, err := g.resolveSessionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	spans, err := projects.FileAttribution(ctx, dir, in.GetRelPath(), contents)
	if err != nil {
		return nil, err
	}
	resp := &clefpb.ReadFileResponse{RelPath: in.GetRelPath(), Revision: revision}
	for _, span := range spans {
		resp.Attribution = append(resp.Attribution, &clefpb.FileAttribution{
			StartLine: clampInt32(span.StartLine), Count: clampInt32(span.Count), CommitId: span.CommitID,
			Author: g.scrubber.ScrubString(span.Author), Timestamp: span.Timestamp, Summary: g.scrubber.ScrubString(span.Summary),
		})
	}
	return resp, nil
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
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	if _, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId()); err != nil {
		return nil, err
	}
	entry, err := g.projects.CreateWorkspaceDir(in.GetProjectId(), "project", in.GetSessionId(), in.GetRelPath())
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
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	if _, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId()); err != nil {
		return nil, err
	}
	entry, err := g.projects.RenameWorkspacePath(in.GetProjectId(), "project", in.GetSessionId(), in.GetOldPath(), in.GetNewPath())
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
	relPath := strings.TrimSpace(in.GetRelPath())
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	if _, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId()); err != nil {
		return nil, err
	}
	if err := g.projects.DeleteWorkspacePath(in.GetProjectId(), "project", in.GetSessionId(), relPath); err != nil {
		return nil, err
	}
	return &clefpb.ProjectPathMutationResponse{Ok: true, RelPath: relPath}, nil
}

func (g *Gateway) opProjectWriteFile(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "editing files requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.WriteFileRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForProject(in.GetProjectId()); hostID != "" {
		if len(in.GetDocumentEdits()) > 0 {
			return nil, protectedReview()
		}
		var resp clefpb.WriteFileResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_PROJECT_WRITE_FILE, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	g.worktreeMu.Lock()
	defer g.worktreeMu.Unlock()
	if _, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId()); err != nil {
		return nil, err
	}
	data := []byte(in.GetContent())
	if len(in.GetDocumentEdits()) > 0 {
		if !localToolUser(conn) {
			return nil, protectedReview()
		}
		updated, err := g.editDocument(ctx, &in)
		if err != nil {
			return nil, err
		}
		data = updated
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	meta, err := g.projects.WriteWorkspaceFile(in.GetProjectId(), "project", in.GetSessionId(), in.GetRelPath(), data, in.GetExpectedRevision())
	if err != nil {
		return nil, err
	}
	return &clefpb.WriteFileResponse{Revision: meta.Revision}, nil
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
	data = g.scrubber.ScrubBytes(data)
	chunk, err := bus.EncodeBinaryChunk(req.GetReqId(), data)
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

func (g *Gateway) verifiedProjectRoots(ctx context.Context, in *clefpb.CreateProjectRequest, isLocal bool) ([]string, error) {
	dirs, err := g.cleanValidatedProjectDirs(in.GetDir(), in.GetDirs())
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
