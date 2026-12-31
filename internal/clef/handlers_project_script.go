package clef

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	projectScriptMaxOutputBytes = 256 * 1024
)

func (g *Gateway) opProjectConfigGet(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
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
		VerifiedCommit:     g.currentVerifiedCommit(ctx, conn, pid, dir, in.VerificationRunId),
		VerificationRunId:  in.VerificationRunId,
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
		runCtx, cancel = projectScriptBudget.bind(runCtx)
		defer cancel()
	}
	shellBin, shellArgs := projectScriptShellArgs(script.Command)
	spec := sandbox.ExecSpec{
		SessionID:       sandbox.CommandSessionID("script", sessionID+"-"+script.Name),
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
	stdoutBuf := sandbox.NewOutputBuffer(projectScriptMaxOutputBytes)
	stderrBuf := sandbox.NewOutputBuffer(projectScriptMaxOutputBytes)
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
