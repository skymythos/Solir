package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clefclient"
	"github.com/SkyMythos-ai/skybot/internal/store"
)

const cliVersion = "v2.0.0-solir"

type cliPaths struct {
	home      string
	sockPath  string
	tokenPath string
}

func main() {
	if err := runCLI(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "slr: %v\n", err)
		os.Exit(1)
	}
}

func resolveCLIPaths() (cliPaths, error) {
	home, err := store.ResolveHome()
	if err != nil {
		return cliPaths{}, err
	}
	runDir := filepath.Join(home, "run")
	return cliPaths{
		home:      home,
		sockPath:  filepath.Join(runDir, "solird.sock"),
		tokenPath: filepath.Join(runDir, "solird.token"),
	}, nil
}

func runCLI(args []string, stdout, stderr io.Writer) error {
	cmd := "help"
	if len(args) > 0 {
		cmd = args[0]
		args = args[1:]
	}
	paths, err := resolveCLIPaths()
	if err != nil {
		return err
	}
	return dispatchCLICommand(context.Background(), cmd, paths, args, stdout, stderr)
}

func dispatchCLICommand(ctx context.Context, cmd string, paths cliPaths, args []string, stdout, _ io.Writer) error {
	switch cmd {
	case "version", "--version", "-v":
		_, err := fmt.Fprintf(stdout, "Solir CLI (slr) %s | Clef UDS | home=%s\n", cliVersion, paths.home)
		return err
	case "help", "--help", "-h":
		printUsage(stdout)
		return nil
	case "daemon":
		return runDaemonSubcommand(ctx, paths, args, stdout)
	case "status":
		return runStatusCommand(ctx, paths, stdout)
	case "projects":
		return runProjectsCommand(ctx, paths, stdout)
	case "sessions":
		return runSessionsCommand(ctx, paths, stdout)
	case "run":
		return runPromptCommand(ctx, paths, args, stdout)
	default:
		return fmt.Errorf("unknown command %q (run 'slr help')", cmd)
	}
}

func resolveSolirdExecutable() (string, error) {
	if explicit := strings.TrimSpace(os.Getenv("SOLIRD_BIN")); explicit != "" {
		if info, err := os.Stat(explicit); err == nil && !info.IsDir() {
			return explicit, nil
		}
	}
	selfExe, err := os.Executable()
	if err == nil {
		candidate := filepath.Join(filepath.Dir(selfExe), "solird")
		if info, sErr := os.Stat(candidate); sErr == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("solird binary not found (set SOLIRD_BIN or place solird next to slr)")
}

func dialDaemon(ctx context.Context, paths cliPaths, handlers clefclient.Handlers) (*clefclient.Client, error) {
	token, _ := clefclient.ReadBootToken(paths.tokenPath)
	return clefclient.Dial(ctx, paths.sockPath, token, handlers)
}

func ensureDaemonClient(ctx context.Context, paths cliPaths, handlers clefclient.Handlers) (*clefclient.Client, error) {
	client, err := dialDaemon(ctx, paths, handlers)
	if err == nil {
		return client, nil
	}
	if err := startResidentDaemon(paths); err != nil {
		return nil, err
	}
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		client, err = dialDaemon(ctx, paths, handlers)
		if err == nil {
			return client, nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return nil, fmt.Errorf("timed out connecting to solird at %s: %w", paths.sockPath, err)
}

func startResidentDaemon(paths cliPaths) error {
	bin, err := resolveSolirdExecutable()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(paths.sockPath), 0o700); err != nil {
		return err
	}
	devNull, err := os.OpenFile(os.DevNull, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer func() { _ = devNull.Close() }()
	argv := []string{bin, "--socket", paths.sockPath, "--resident"}
	attr := &os.ProcAttr{
		Files: []*os.File{devNull, devNull, devNull},
		Sys:   &syscall.SysProcAttr{Setsid: true},
	}
	proc, err := os.StartProcess(bin, argv, attr)
	if err != nil {
		return fmt.Errorf("start solird --resident: %w", err)
	}
	return proc.Release()
}

func runDaemonSubcommand(ctx context.Context, paths cliPaths, args []string, stdout io.Writer) error {
	sub := "status"
	if len(args) > 0 {
		sub = args[0]
	}
	switch sub {
	case "start":
		client, err := ensureDaemonClient(ctx, paths, clefclient.Handlers{})
		if err != nil {
			return err
		}
		defer func() { _ = client.Close() }()
		_, err = fmt.Fprintf(stdout, "solird is running at %s\n", paths.sockPath)
		return err
	case "status":
		client, err := dialDaemon(ctx, paths, clefclient.Handlers{})
		if err != nil {
			_, wErr := fmt.Fprintf(stdout, "solird is stopped (socket=%s)\n", paths.sockPath)
			return wErr
		}
		defer func() { _ = client.Close() }()
		var boot clefpb.BootstrapResponse
		if err := client.Call(ctx, clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{}, &boot); err != nil {
			return err
		}
		_, err = fmt.Fprintf(stdout, "solird running epoch=%d socket=%s\n", boot.GetDaemonEpoch(), paths.sockPath)
		return err
	case "stop":
		return stopResidentDaemon(paths, stdout)
	default:
		return fmt.Errorf("unknown daemon subcommand %q (use start|status|stop)", sub)
	}
}

func stopResidentDaemon(paths cliPaths, stdout io.Writer) error {
	pidPath := filepath.Join(filepath.Dir(paths.sockPath), "solird.pid")
	raw, err := os.ReadFile(pidPath)
	if err != nil {
		_, wErr := fmt.Fprintf(stdout, "solird is not running (no pid file at %s)\n", pidPath)
		return wErr
	}
	var pid int
	if _, sErr := fmt.Sscanf(strings.TrimSpace(string(raw)), "%d", &pid); sErr != nil || pid <= 0 {
		return fmt.Errorf("invalid pid file %s", pidPath)
	}
	proc, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	if err := proc.Signal(syscall.SIGTERM); err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "sent SIGTERM to solird pid=%d\n", pid)
	return err
}

func runStatusCommand(ctx context.Context, paths cliPaths, stdout io.Writer) error {
	client, err := ensureDaemonClient(ctx, paths, clefclient.Handlers{})
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	var boot clefpb.BootstrapResponse
	if err := client.Call(ctx, clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{}, &boot); err != nil {
		return err
	}
	p2p := boot.GetP2P()
	_, err = fmt.Fprintf(
		stdout,
		"Solir epoch=%d projects=%d sessions=%d clis=%d permission=%s p2p=%s node=%s\n",
		boot.GetDaemonEpoch(),
		len(boot.GetProjects()),
		len(boot.GetSessions()),
		len(boot.GetClis()),
		boot.GetPermissionMode().String(),
		p2p.GetMode(),
		p2p.GetNodeId(),
	)
	return err
}

func runProjectsCommand(ctx context.Context, paths cliPaths, stdout io.Writer) error {
	client, err := ensureDaemonClient(ctx, paths, clefclient.Handlers{})
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	var boot clefpb.BootstrapResponse
	if err := client.Call(ctx, clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{}, &boot); err != nil {
		return err
	}
	for _, p := range boot.GetProjects() {
		if _, err := fmt.Fprintf(stdout, "%-24s %-20s %s (%s)\n", p.GetId(), p.GetName(), p.GetDir(), p.GetExecutionEnv().String()); err != nil {
			return err
		}
	}
	return nil
}

func runSessionsCommand(ctx context.Context, paths cliPaths, stdout io.Writer) error {
	client, err := ensureDaemonClient(ctx, paths, clefclient.Handlers{})
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	var boot clefpb.BootstrapResponse
	if err := client.Call(ctx, clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{}, &boot); err != nil {
		return err
	}
	for _, s := range boot.GetSessions() {
		if _, err := fmt.Fprintf(stdout, "%-24s %-10s %-16s %s\n", s.GetId(), s.GetToolId(), s.GetProjectId(), s.GetTitle()); err != nil {
			return err
		}
	}
	return nil
}

type runPromptFlags struct {
	projectID string
	sessionID string
	toolID    string
	model     string
	prompt    string
}

func parseRunPromptFlags(args []string) (runPromptFlags, error) {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	projectID := fs.String("project", "", "Project ID")
	sessionID := fs.String("session", "", "Existing session ID")
	toolID := fs.String("tool", "claude", "CLI tool ID")
	model := fs.String("model", "", "Optional model override")
	if err := fs.Parse(args); err != nil {
		return runPromptFlags{}, err
	}
	prompt := strings.TrimSpace(strings.Join(fs.Args(), " "))
	if prompt == "" {
		return runPromptFlags{}, fmt.Errorf("usage: slr run [--project <id>] [--session <id>] [--tool <cli>] [--model <model>] <prompt>")
	}
	return runPromptFlags{
		projectID: strings.TrimSpace(*projectID),
		sessionID: strings.TrimSpace(*sessionID),
		toolID:    strings.TrimSpace(*toolID),
		model:     strings.TrimSpace(*model),
		prompt:    prompt,
	}, nil
}

func runPromptCommand(ctx context.Context, paths cliPaths, args []string, stdout io.Writer) error {
	parsed, err := parseRunPromptFlags(args)
	if err != nil {
		return err
	}
	doneCh := make(chan string, 1)
	var targetSID atomic.Value
	targetSID.Store(parsed.sessionID)
	handlers := clefclient.Handlers{
		OnSyncDelta: func(delta *clefpb.SyncDelta) {
			sid, _ := targetSID.Load().(string)
			handleRunSyncDelta(delta, sid, stdout, doneCh)
		},
	}
	client, err := ensureDaemonClient(ctx, paths, handlers)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	if err := client.SendSyncHello("", nil); err != nil {
		return err
	}
	sid, err := ensureTargetSession(ctx, client, parsed)
	if err != nil {
		return err
	}
	targetSID.Store(sid)
	var sendResp clefpb.SendPromptResponse
	err = client.Call(ctx, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sid,
		ProjectId: parsed.projectID,
		ToolId:    parsed.toolID,
		Model:     parsed.model,
		Prompt:    parsed.prompt,
	}, &sendResp)
	if err != nil {
		return err
	}
	select {
	case errMsg := <-doneCh:
		if errMsg != "" {
			return fmt.Errorf("%s", errMsg)
		}
		_, err = fmt.Fprintln(stdout)
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func ensureTargetSession(ctx context.Context, client *clefclient.Client, parsed runPromptFlags) (string, error) {
	if parsed.sessionID != "" {
		return parsed.sessionID, nil
	}
	var created clefpb.Session
	err := client.Call(ctx, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:     parsed.prompt,
		ProjectId: parsed.projectID,
		ToolId:    parsed.toolID,
		Model:     parsed.model,
	}, &created)
	if err != nil {
		return "", err
	}
	return created.GetId(), nil
}

func handleRunSyncDelta(delta *clefpb.SyncDelta, sessionID string, stdout io.Writer, doneCh chan<- string) {
	if delta == nil || sessionID == "" || delta.GetSessionId() != sessionID {
		return
	}
	switch delta.GetOp() {
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA:
		var item clefpb.ItemDelta
		if err := proto.Unmarshal(delta.GetPayload(), &item); err == nil && item.GetDelta() != "" {
			if _, wErr := fmt.Fprint(stdout, item.GetDelta()); wErr != nil {
				doneCh <- wErr.Error()
			}
		}
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED:
		var ev clefpb.TurnEvent
		if err := proto.Unmarshal(delta.GetPayload(), &ev); err == nil {
			doneCh <- ev.GetError()
			return
		}
		doneCh <- ""
	}
}

func printUsage(stdout io.Writer) {
	_, _ = fmt.Fprint(stdout, `Solir CLI (slr) — Clef Unix-Socket Control Plane Client

Usage:
  slr status                               Show live solird status
  slr projects                             List projects registered in solird
  slr sessions                             List sessions in solird
  slr run [flags] "<prompt>"               Create or reuse a session and stream output
  slr daemon [start|status|stop]           Manage resident solird background daemon
  slr version                              Show Solir CLI version and home path
`)
}
