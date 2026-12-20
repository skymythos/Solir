package clef

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"runtime"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	projectScriptDefaultTimeout = 120 * time.Second
	projectScriptMaxOutputBytes = 256 * 1024
)

func (g *Gateway) registerGitPortsPRHandlers() {
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_STATUS] = g.opGitStatus
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE] = g.opGitStageUnstage
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_DISCARD] = g.opGitDiscard
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_COMMIT] = g.opGitCommit
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_BRANCHES] = g.opGitBranches
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_STASH] = g.opGitStash
	g.handlers[clefpb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC] = g.opGitLogAndSync
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_GET] = g.opProjectConfigGet
	g.handlers[clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_RUN_SCRIPT] = g.opProjectConfigRunScript
	g.handlers[clefpb.ClefOp_CLEF_OP_PORTS_LIST] = g.opPortsList
	g.handlers[clefpb.ClefOp_CLEF_OP_PORTS_KILL] = g.opPortsKill
	g.handlers[clefpb.ClefOp_CLEF_OP_GITHUB_PR_STATUS] = g.opGitHubPRStatus
	g.handlers[clefpb.ClefOp_CLEF_OP_GITHUB_PR_CREATE] = g.opGitHubPRCreate
}

func (g *Gateway) resolveSessionDir(projectID, sessionID string) (string, error) {
	_, dir, err := g.resolveWorkspaceActionDir(projectID, sessionID)
	return dir, err
}

func (g *Gateway) resolveWorkspaceActionDir(projectID, sessionID string) (string, string, error) {
	pid := strings.TrimSpace(projectID)
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return g.resolveLocalProjectDir(pid)
	}
	sess, remote := g.isRemoteSession(sid)
	if sess == nil || remote || sess.GetProjectId() == "" {
		return "", "", fmt.Errorf("local workspace unavailable for session %q", sid)
	}
	if pid != "" && pid != sess.GetProjectId() {
		return "", "", errors.New("session does not belong to the requested project")
	}
	pid, dir, err := g.resolveLocalProjectDir(sess.GetProjectId())
	if err != nil {
		return "", "", err
	}
	wt := strings.TrimSpace(sess.GetWorktreePath())
	if wt == "" && sess.GetWorktreeMode() != "worktree" {
		return pid, dir, nil
	}
	if err := g.validateWorkspaceLocation(sess); err != nil {
		return "", "", err
	}
	return pid, wt, nil
}

func (g *Gateway) resolveLocalProjectDir(pid string) (string, string, error) {
	if pid == "" {
		return "", "", errors.New("project_id is required")
	}
	project, remote := g.isRemoteProject(pid)
	if project == nil || remote || strings.TrimSpace(project.GetDir()) == "" {
		return "", "", fmt.Errorf("local project %q not found", pid)
	}
	return pid, project.GetDir(), nil
}

func (g *Gateway) opGitStatus(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.GitStatusRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForWorkspace(in.GetProjectId(), in.GetSessionId()); hostID != "" {
		var resp clefpb.GitStatusResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_GIT_STATUS, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	_, dir, err := g.resolveWorkspaceActionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if in.GetInspectBaseline() {
		if in.GetSessionId() != "" {
			return nil, errors.New("inspect the source project, not an existing session")
		}
		base, err := projects.InspectBaseline(ctx, dir)
		if err != nil {
			return nil, err
		}
		out := gitStatusToPB(base.Status)
		out.BaselineRevision = base.Revision
		return out, nil
	}
	st, err := projects.GitStatus(ctx, dir)
	if err != nil {
		return nil, err
	}
	return gitStatusToPB(st), nil
}

func (g *Gateway) opGitStageUnstage(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git staging requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitStageUnstageRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	dir, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if err := projects.GitStageUnstage(ctx, dir, in.GetPaths(), in.GetStage(), in.GetAll(), in.GetPatch()); err != nil {
		return nil, err
	}
	st, err := projects.GitStatus(ctx, dir)
	if err != nil {
		return nil, err
	}
	return gitStatusToPB(st), nil
}

func (g *Gateway) opGitDiscard(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git discard requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitDiscardRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	dir, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	if err := projects.GitDiscard(ctx, dir, in.GetPaths(), in.GetIncludeUntracked()); err != nil {
		return nil, err
	}
	st, err := projects.GitStatus(ctx, dir)
	if err != nil {
		return nil, err
	}
	return gitStatusToPB(st), nil
}

func (g *Gateway) opGitCommit(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git commit requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitCommitRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForWorkspace(in.GetProjectId(), in.GetSessionId()); hostID != "" {
		var resp clefpb.GitCommitResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_GIT_COMMIT, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	dir, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	res, err := projects.GitCommit(ctx, dir, in.GetMessage(), in.GetAmend())
	if err != nil {
		return nil, err
	}
	return &clefpb.GitCommitResponse{
		CommitSha: res.CommitSHA,
		Summary:   res.Summary,
	}, nil
}

func (g *Gateway) opGitBranches(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git branch operations require local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitBranchesRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForWorkspace(in.GetProjectId(), in.GetSessionId()); hostID != "" {
		var resp clefpb.GitBranchesResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_GIT_BRANCHES, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	dir, err := g.resolveSessionDir(in.GetProjectId(), in.GetSessionId())
	if action := in.GetAction(); action != "" && action != "list" && action != "log" {
		dir, err = g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	}
	if err != nil {
		return nil, err
	}
	res, err := projects.GitBranches(ctx, dir, in.GetAction(), in.GetBranchName(), in.GetStartPoint(), in.GetForce())
	if err != nil {
		return nil, err
	}
	branches := make([]*clefpb.GitBranchInfo, 0, len(res.Branches))
	for _, b := range res.Branches {
		branches = append(branches, &clefpb.GitBranchInfo{
			Name:            b.Name,
			Current:         b.Current,
			Upstream:        b.Upstream,
			HeadSha:         b.HeadSHA,
			Merged:          b.Merged,
			UnmergedCommits: clampInt32(b.UnmergedCommits),
		})
	}
	return &clefpb.GitBranchesResponse{
		CurrentBranch:       res.CurrentBranch,
		Branches:            branches,
		RefusedUnmergedWork: res.RefusedUnmergedWork,
		Detail:              res.Detail,
	}, nil
}

func (g *Gateway) opGitStash(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git stash operations require local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitStashRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	dir, err := g.resolveSessionDir(in.GetProjectId(), in.GetSessionId())
	if action := in.GetAction(); action != "" && action != "list" && action != "log" {
		dir, err = g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	}
	if err != nil {
		return nil, err
	}
	res, err := projects.GitStash(ctx, dir, in.GetAction(), in.GetMessage(), in.GetRef())
	if err != nil {
		return nil, err
	}
	entries := make([]*clefpb.GitStashEntry, 0, len(res.Entries))
	for _, e := range res.Entries {
		entries = append(entries, &clefpb.GitStashEntry{
			Ref:       e.Ref,
			Message:   e.Message,
			CreatedAt: e.CreatedAt,
		})
	}
	return &clefpb.GitStashResponse{
		Entries: entries,
		Detail:  res.Detail,
	}, nil
}

func (g *Gateway) opGitLogAndSync(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "git log and sync operations require local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitLogAndSyncRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	if hostID := g.sshHostForWorkspace(in.GetProjectId(), in.GetSessionId()); hostID != "" {
		var resp clefpb.GitLogAndSyncResponse
		if err := g.proxySSHOp(ctx, hostID, clefpb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC, &in, &resp); err != nil {
			return nil, err
		}
		return &resp, nil
	}
	dir, err := g.resolveSessionDir(in.GetProjectId(), in.GetSessionId())
	if action := in.GetAction(); action != "" && action != "list" && action != "log" {
		dir, err = g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	}
	if err != nil {
		return nil, err
	}
	res, err := projects.GitLogAndSync(ctx, dir, in.GetAction(), int(in.GetLimit()))
	if err != nil {
		return nil, err
	}
	commits := make([]*clefpb.GitCommitEntry, 0, len(res.Commits))
	for _, c := range res.Commits {
		commits = append(commits, &clefpb.GitCommitEntry{
			Sha:        c.SHA,
			ShortSha:   c.ShortSHA,
			Subject:    c.Subject,
			Author:     c.Author,
			AuthoredAt: c.AuthoredAt,
		})
	}
	return &clefpb.GitLogAndSyncResponse{
		Commits: commits,
		Detail:  res.Detail,
	}, nil
}

func (g *Gateway) opProjectConfigGet(_ context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.ProjectConfigGetRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid, dir, err := g.resolveProjectRepoDir(in.GetProjectId())
	if err != nil {
		return nil, err
	}
	cfg, err := hooks.LoadProjectConfig(dir)
	if err != nil {
		return nil, err
	}
	if !cfg.Found {
		return &clefpb.ProjectConfigResponse{
			ProjectId: pid,
			Found:     false,
		}, nil
	}
	ports := make([]int32, 0, len(cfg.DeclaredPorts))
	for _, p := range cfg.DeclaredPorts {
		ports = append(ports, clampInt32(p))
	}
	return &clefpb.ProjectConfigResponse{
		ProjectId:          pid,
		ConfigPath:         cfg.ConfigPath,
		Found:              true,
		SetupScripts:       g.projectScriptsToPB(pid, cfg.ConfigPath, cfg.SetupScripts),
		ArchiveScripts:     g.projectScriptsToPB(pid, cfg.ConfigPath, cfg.ArchiveScripts),
		NamedScripts:       g.projectScriptsToPB(pid, cfg.ConfigPath, cfg.NamedScripts),
		DeclaredPorts:      ports,
		RequireQualityGate: cfg.RequireQualityGate,
		DefaultCli:         cfg.Defaults.CLI,
		DefaultModel:       cfg.Defaults.Model,
		DefaultProfile:     cfg.Defaults.Profile,
	}, nil
}

func (g *Gateway) opProjectConfigRunScript(
	ctx context.Context,
	conn *peerConn,
	req *clefpb.RpcRequest,
) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "running project config scripts requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.ProjectConfigRunScriptRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	pid := in.GetProjectId()
	workDir, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	cfg, err := loadProjectConfigForRun(workDir)
	if err != nil {
		return nil, err
	}
	script, ok := cfg.FindScript(in.GetPhase(), in.GetScriptName())
	if !ok {
		return nil, fmt.Errorf("project config script %q not found", in.GetScriptName())
	}
	trusted, err := g.verifyOrApproveProjectScriptTrust(conn, pid, cfg.ConfigPath, script, in.GetApproveTrust())
	if err != nil {
		return nil, err
	}
	if !trusted {
		return &clefpb.ProjectConfigRunScriptResponse{
			ScriptName:       script.Name,
			ExitCode:         -1,
			BlockedUntrusted: true,
			Stderr:           "project script blocked: trust approval required",
		}, nil
	}
	layout, err := g.resolveProjectScriptLayout()
	if err != nil {
		return nil, err
	}
	return g.executeTrustedProjectScript(ctx, pid, in.GetSessionId(), workDir, script, layout, false)
}

func loadProjectConfigForRun(workDir string) (hooks.ProjectConfig, error) {
	cfg, err := hooks.LoadProjectConfig(workDir)
	if err != nil {
		return hooks.ProjectConfig{}, err
	}
	if cfg.Found {
		return cfg, nil
	}
	return hooks.ProjectConfig{}, errors.New("solir.yaml not found in project")
}

func (g *Gateway) verifyOrApproveProjectScriptTrust(
	conn *peerConn,
	projectID, configPath string,
	script hooks.ProjectScript,
	approveTrust bool,
) (bool, error) {
	if g.trustLedger == nil {
		return false, nil
	}
	trustID := projectScriptTrustID(projectID, script.Phase, script.Name)
	if approveTrust && conn != nil && isLocalIPCTransport(conn.peer.Transport) {
		if _, err := g.trustLedger.SetTrust(
			trustID,
			auth.TrustKindWorkspaceSetup,
			configPath,
			script.ContentSHA256,
			true,
			nil,
		); err != nil {
			return false, err
		}
	}
	eval := g.trustLedger.Evaluate(
		trustID,
		auth.TrustKindWorkspaceSetup,
		configPath,
		script.ContentSHA256,
		nil,
	)
	return eval.Status == auth.TrustStatusTrusted, nil
}

func (g *Gateway) executeTrustedProjectScript(
	ctx context.Context,
	projectID, sessionID, workDir string,
	script hooks.ProjectScript,
	layout *sandbox.SandboxLayout,
	readOnly bool,
) (*clefpb.ProjectConfigRunScriptResponse, error) {
	if g.cfg.Driver == nil {
		return nil, errors.New("sandbox driver unavailable")
	}
	runCtx := ctx
	var cancel context.CancelFunc
	if _, hasDeadline := runCtx.Deadline(); !hasDeadline {
		runCtx, cancel = context.WithTimeout(runCtx, projectScriptDefaultTimeout)
		defer cancel()
	}
	shellBin, shellArgs := projectScriptShellArgs(script.Command)
	spec := sandbox.ExecSpec{
		SessionID:       sanitizeScriptSessionID("script-" + sessionID + "-" + script.Name),
		ProfileID:       "script-" + sessionID,
		WorkDir:         workDir,
		ReadOnlyWorkDir: readOnly,
		Binary:          shellBin,
		Args:            shellArgs,
		Env: map[string]string{
			"SOLIR_PROJECT_ID":   projectID,
			"SOLIR_SCRIPT_PHASE": script.Phase,
			"SOLIR_SCRIPT_NAME":  script.Name,
		},
		Layout:   layout,
		UserHome: g.cfg.UserHome,
		ProxyURL: g.ProxyURL(),
	}
	start := time.Now()
	prepared, err := g.cfg.Driver.Prepare(runCtx, spec)
	if err != nil {
		return nil, err
	}
	if prepared.Cleanup != nil {
		defer prepared.Cleanup()
	}
	stdoutBuf := &boundedScriptBuffer{max: projectScriptMaxOutputBytes}
	stderrBuf := &boundedScriptBuffer{max: projectScriptMaxOutputBytes}
	prepared.Cmd.Stdout = stdoutBuf
	prepared.Cmd.Stderr = stderrBuf

	runErr := prepared.Cmd.Run()
	durationMs := time.Since(start).Milliseconds()
	exitCode, timedOut, fatalErr := resolvePluginExitCode(runCtx, runErr)
	if fatalErr != nil {
		return nil, fatalErr
	}
	scrubbedStdout := g.scrubPluginText(stdoutBuf.String())
	scrubbedStderr := g.scrubPluginText(stderrBuf.String())
	if timedOut && strings.TrimSpace(scrubbedStderr) == "" {
		scrubbedStderr = "project script timed out"
	}
	return &clefpb.ProjectConfigRunScriptResponse{
		ScriptName:       script.Name,
		ExitCode:         exitCode,
		Stdout:           scrubbedStdout,
		Stderr:           scrubbedStderr,
		BlockedUntrusted: false,
		DurationMs:       durationMs,
	}, nil
}

func (g *Gateway) resolveProjectScriptLayout() (*sandbox.SandboxLayout, error) {
	if g.cfg.Policy != nil {
		if layout, err := g.cfg.Policy.Layout(); err == nil && layout != nil {
			return layout, nil
		}
	}
	return sandbox.NewLayout(g.resolveSandboxRootPath())
}

func (g *Gateway) opPortsList(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.PortsListRequest
	if len(req.GetPayload()) > 0 {
		if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
			return nil, err
		}
	}
	entries, err := projects.ListListeningPorts(ctx, g.snapshotProjectDirs())
	if err != nil {
		return nil, err
	}
	filterProjectID := strings.TrimSpace(in.GetProjectId())
	out := make([]*clefpb.ListeningPortEntry, 0, len(entries))
	for _, e := range entries {
		if filterProjectID != "" && e.ProjectID != filterProjectID {
			continue
		}
		out = append(out, &clefpb.ListeningPortEntry{
			Port:         clampInt32(e.Port),
			Address:      e.Address,
			Pid:          clampInt32(e.PID),
			Command:      e.Command,
			Cwd:          e.Cwd,
			ProjectId:    e.ProjectID,
			Url:          e.URL,
			OwnedBySolir: e.OwnedBySolir,
		})
	}
	return &clefpb.PortsListResponse{Ports: out}, nil
}

func (g *Gateway) opPortsKill(_ context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "stopping local processes requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.PortsKillRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	protected := g.collectProtectedHostPIDs(conn)
	if err := projects.KillListeningPort(int(in.GetPid()), protected); err != nil {
		return nil, err
	}
	return &clefpb.PortsKillResponse{
		Killed: true,
		Pid:    in.GetPid(),
		Detail: "sent SIGTERM",
	}, nil
}

func (g *Gateway) opGitHubPRStatus(ctx context.Context, _ *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	var in clefpb.GitHubPullRequestStatusRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	_, dir, err := g.resolveWorkspaceActionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	st, err := projects.InspectGitHubPR(ctx, dir)
	if err != nil {
		return nil, err
	}
	return gitHubPRStatusToPB(st), nil
}

func (g *Gateway) opGitHubPRCreate(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if err := requireLocalIPCPeer(conn, "creating GitHub pull requests requires local native host"); err != nil {
		return nil, err
	}
	var in clefpb.GitHubPullRequestCreateRequest
	if err := proto.Unmarshal(req.GetPayload(), &in); err != nil {
		return nil, err
	}
	dir, err := g.resolveWritableSessionDir(in.GetProjectId(), in.GetSessionId())
	if err != nil {
		return nil, err
	}
	st, err := projects.CreateGitHubPR(ctx, dir, in.GetTitle(), in.GetBody(), in.GetBaseBranch(), in.GetDraft())
	if err != nil {
		return nil, err
	}
	return gitHubPRStatusToPB(st), nil
}

func (g *Gateway) snapshotProjectDirs() map[string]string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	out := make(map[string]string, len(g.projectsMeta))
	for id, proj := range g.projectsMeta {
		if proj != nil && strings.TrimSpace(proj.GetDir()) != "" {
			out[id] = proj.GetDir()
		}
	}
	return out
}

func (g *Gateway) collectProtectedHostPIDs(conn *peerConn) map[int]bool {
	protected := map[int]bool{
		os.Getpid():  true,
		os.Getppid(): true,
	}
	if conn != nil && conn.peer.PeerPID > 1 {
		protected[conn.peer.PeerPID] = true
	}
	for _, p := range g.snapshotPeers() {
		if p != nil && p.peer.PeerPID > 1 {
			protected[p.peer.PeerPID] = true
		}
	}
	return protected
}

func (g *Gateway) projectScriptsToPB(projectID, configPath string, scripts []hooks.ProjectScript) []*clefpb.ProjectConfigScript {
	out := make([]*clefpb.ProjectConfigScript, 0, len(scripts))
	for _, s := range scripts {
		trusted := false
		if g.trustLedger != nil {
			eval := g.trustLedger.Evaluate(
				projectScriptTrustID(projectID, s.Phase, s.Name),
				auth.TrustKindWorkspaceSetup,
				configPath,
				s.ContentSHA256,
				nil,
			)
			trusted = eval.Status == auth.TrustStatusTrusted
		}
		out = append(out, &clefpb.ProjectConfigScript{
			Name:          s.Name,
			Command:       s.Command,
			Phase:         s.Phase,
			ContentSha256: s.ContentSHA256,
			Trusted:       trusted,
		})
	}
	return out
}

func projectScriptTrustID(projectID, phase, name string) string {
	return fmt.Sprintf("project-script:%s:%s:%s", strings.TrimSpace(projectID), strings.TrimSpace(phase), strings.TrimSpace(name))
}

func projectScriptShellArgs(command string) (string, []string) {
	if runtime.GOOS == "windows" {
		return "cmd.exe", []string{"/c", command}
	}
	return "/bin/sh", []string{"-c", command}
}

func sanitizeScriptSessionID(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		isAlphaNum := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
		if isAlphaNum || r == '-' || r == '_' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	if b.Len() == 0 {
		return "project-script"
	}
	return b.String()
}

func gitStatusToPB(st projects.GitStatusResult) *clefpb.GitStatusResponse {
	files := make([]*clefpb.GitFileStatus, 0, len(st.Files))
	for _, f := range st.Files {
		files = append(files, &clefpb.GitFileStatus{
			Path:         f.Path,
			StagedCode:   f.StagedCode,
			UnstagedCode: f.UnstagedCode,
			Untracked:    f.Untracked,
			Conflicted:   f.Conflicted,
			Additions:    clampInt32(f.Additions),
			Deletions:    clampInt32(f.Deletions),
		})
	}
	return &clefpb.GitStatusResponse{
		IsGitRepo:  st.IsGitRepo,
		Branch:     st.Branch,
		Upstream:   st.Upstream,
		Ahead:      clampInt32(st.Ahead),
		Behind:     clampInt32(st.Behind),
		HeadSha:    st.HeadSHA,
		Files:      files,
		StashCount: clampInt32(st.StashCount),
	}
}

func gitHubPRStatusToPB(st projects.GitHubPRStatus) *clefpb.GitHubPullRequestStatusResponse {
	checks := make([]*clefpb.GitHubCheckRun, 0, len(st.Checks))
	for _, c := range st.Checks {
		checks = append(checks, &clefpb.GitHubCheckRun{
			Name:       c.Name,
			Status:     c.Status,
			Conclusion: c.Conclusion,
			DetailsUrl: c.DetailsURL,
		})
	}
	return &clefpb.GitHubPullRequestStatusResponse{
		GhAvailable:    st.GHAvailable,
		HasPr:          st.HasPR,
		Number:         clampInt32(st.Number),
		Title:          st.Title,
		State:          st.State,
		Url:            st.URL,
		HeadBranch:     st.HeadBranch,
		BaseBranch:     st.BaseBranch,
		Mergeable:      st.Mergeable,
		ReviewDecision: st.ReviewDecision,
		IsDraft:        st.IsDraft,
		Checks:         checks,
		Detail:         st.Detail,
	}
}

type boundedScriptBuffer struct {
	max int
	buf bytes.Buffer
}

func (b *boundedScriptBuffer) Write(p []byte) (int, error) {
	total := len(p)
	remaining := b.max - b.buf.Len()
	if remaining <= 0 {
		return total, nil
	}
	if len(p) > remaining {
		p = p[:remaining]
	}
	if _, err := b.buf.Write(p); err != nil {
		return 0, err
	}
	return total, nil
}

func (b *boundedScriptBuffer) String() string {
	return b.buf.String()
}
