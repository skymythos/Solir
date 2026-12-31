package clef

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func newSSHTestGatewayWithProjects(t *testing.T) (*Gateway, string) {
	t.Helper()
	solirHome := t.TempDir()
	userHome := t.TempDir()
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Trust:     trust,
		Bus:       bus.NewEventBus(64),
		Sessions:  sessions,
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	return gw, userHome
}

func startLocalUDSGatewayServer(t *testing.T, gw *Gateway) (string, func()) {
	t.Helper()
	sockDir, err := os.MkdirTemp("/tmp", "s-ssh-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sock := filepath.Join(sockDir, "r.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer func() { _ = c.Close() }()
				_ = gw.ServeStream(ctx, c, PeerContext{Transport: "unix-socket", Principal: auth.Principal{Kind: "local"}})
			}(conn)
		}
	}()
	return sock, func() {
		cancel()
		_ = ln.Close()
		<-done
	}
}

func TestSSHProxyProjectSessionAndPTYRoundTrip(t *testing.T) {
	remoteGW, remoteHome := newSSHTestGatewayWithProjects(t)
	defer func() { _ = remoteGW.Close() }()
	remoteSock, stopRemote := startLocalUDSGatewayServer(t, remoteGW)
	defer stopRemote()

	remoteRepo := filepath.Join(remoteHome, "repo")
	initClefTestGitRepo(t, remoteRepo)
	if err := os.WriteFile(filepath.Join(remoteRepo, "hello.txt"), []byte("hello from ssh host"), 0o600); err != nil {
		t.Fatal(err)
	}

	localGW, _ := newSSHTestGatewayWithProjects(t)
	defer func() { _ = localGW.Close() }()
	if _, err := localGW.sshPeers.Dial(t.Context(), "ssh-box-1", remoteSock, localGW.makeSSHSyncDeltaForwarder("ssh-box-1"), localGW.forwardRemoteSSHPtyChunk); err != nil {
		t.Fatal(err)
	}

	projMsg, err := invokeDirectOp(t, localGW, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name:         "Remote SSH Repo",
		Dir:          remoteRepo,
		ExecutionEnv: clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH,
		SshHostId:    "ssh-box-1",
	})
	if err != nil {
		t.Fatalf("ssh project create failed: %v", err)
	}
	proj := projMsg.(*clefpb.Project)
	if proj.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH || proj.GetSshHostId() != "ssh-box-1" {
		t.Fatalf("unexpected ssh project metadata: %+v", proj)
	}

	filesMsg, err := invokeDirectOp(t, localGW, clefpb.ClefOp_CLEF_OP_PROJECT_LIST_FILES, &clefpb.ListFilesRequest{
		ProjectId: proj.GetId(),
	})
	if err != nil {
		t.Fatalf("ssh list files failed: %v", err)
	}
	files := filesMsg.(*clefpb.ListFilesResponse).GetFiles()
	foundHello := false
	for _, f := range files {
		if f.GetPath() == "hello.txt" {
			foundHello = true
		}
	}
	if !foundHello {
		t.Fatalf("expected hello.txt from remote ssh repo, got %+v", files)
	}

	readMsg, err := invokeDirectOp(t, localGW, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &clefpb.ReadFileRequest{
		ProjectId: proj.GetId(),
		RelPath:   "hello.txt",
	})
	if err != nil {
		t.Fatalf("ssh read file failed: %v", err)
	}
	if !strings.Contains(readMsg.(*clefpb.ReadFileResponse).GetContent(), "hello from ssh host") {
		t.Fatalf("unexpected remote file content: %+v", readMsg)
	}

	sessMsg, err := invokeDirectOp(t, localGW, clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:     "SSH Session",
		ProjectId: proj.GetId(),
		ToolId:    "claude",
	})
	if err != nil {
		t.Fatalf("ssh session create failed: %v", err)
	}
	sess := sessMsg.(*clefpb.Session)
	if sess.GetExecutionEnv() != clefpb.ExecutionEnvironment_EXECUTION_ENVIRONMENT_SSH || sess.GetSshHostId() != "ssh-box-1" {
		t.Fatalf("unexpected ssh session metadata: %+v", sess)
	}

	if _, err := invokeDirectOp(t, localGW, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: sess.GetId(),
		Limit:     10,
	}); err != nil {
		t.Fatalf("ssh load blocks failed: %v", err)
	}

	desktop := PeerContext{Transport: "unix-socket", Principal: auth.Principal{Kind: "local"}}
	if _, err := invokePeerOp(t, localGW, desktop, clefpb.ClefOp_CLEF_OP_PTY_SPAWN, &clefpb.PtySpawnRequest{ProjectId: proj.GetId(), SessionId: sess.GetId(), Cwd: remoteRepo}); err == nil {
		t.Fatal("terminal opened outside the remote worktree")
	}
	baseline, err := invokeDirectOp(t, localGW, clefpb.ClefOp_CLEF_OP_GIT_STATUS, &clefpb.GitStatusRequest{ProjectId: proj.GetId(), InspectBaseline: true})
	if err != nil {
		t.Fatal(err)
	}
	prepared, err := remoteGW.preparePromptWorkspace(t.Context(), remoteGW.sessionSnapshot(sess.GetId()), &clefpb.SendPromptRequest{SessionId: sess.GetId(), WorkspaceMode: "write", BaselineMode: "current", BaselineRevision: baseline.(*clefpb.GitStatusResponse).GetBaselineRevision()})
	if err != nil {
		t.Fatal(err)
	}
	spawnMsg, err := invokePeerOp(t, localGW, desktop, clefpb.ClefOp_CLEF_OP_PTY_SPAWN, &clefpb.PtySpawnRequest{
		Cwd:       prepared.GetWorktreePath(),
		ProjectId: proj.GetId(),
		SessionId: sess.GetId(),
		Cols:      80,
		Rows:      24,
	})
	if err != nil {
		t.Fatalf("ssh pty spawn failed: %v", err)
	}
	ptyID := spawnMsg.(*clefpb.PtySpawnResponse).GetSession().GetSessionId()
	if localGW.sshPeers.PTYHost(ptyID) != "ssh-box-1" {
		t.Fatalf("expected ssh pty host binding for %q", ptyID)
	}
	if _, err := invokePeerOp(t, localGW, desktop, clefpb.ClefOp_CLEF_OP_PTY_KILL, &clefpb.PtyKillRequest{
		SessionId: ptyID,
	}); err != nil {
		t.Fatalf("ssh pty kill failed: %v", err)
	}
}

func TestSSHPeerPoolLifecycle(t *testing.T) {
	remote, _ := newSSHTestGatewayWithProjects(t)
	t.Cleanup(func() {
		if err := remote.Close(); err != nil {
			t.Error(err)
		}
	})
	socket, stop := startLocalUDSGatewayServer(t, remote)
	t.Cleanup(stop)
	local, _ := newSSHTestGatewayWithProjects(t)
	t.Cleanup(func() {
		if err := local.Close(); err != nil {
			t.Error(err)
		}
	})
	peers := &local.sshPeers
	const host = "fixture"
	dial := func() error {
		c, err := peers.Dial(t.Context(), host, socket, local.makeSSHSyncDeltaForwarder(host), local.forwardRemoteSSHPtyChunk)
		if err == nil && c != peers.Client(host) {
			t.Error("duplicate connection replaced an active client")
		}
		return err
	}
	results := make(chan error, 2)
	for range 2 {
		go func() { results <- dial() }()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	first := peers.Client(host)
	if first == nil {
		t.Fatal("missing live client")
	}
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}
	if peers.Client(host) != nil {
		t.Fatal("stale connection retained")
	}
	if err := dial(); err != nil {
		t.Fatal(err)
	}
	current := peers.Client(host)
	if current == nil || current == first {
		t.Fatal("failed to reopen connection")
	}
	peers.RegisterPTY("term", host)
	if !peers.TerminalsBusy() || peers.PTYHost("term") != host {
		t.Fatal("missing active terminal")
	}
	peers.Close()
	peers.RegisterPTY("late", host)
	if peers.TerminalsBusy() || peers.Client(host) != nil || dial() == nil {
		t.Fatal("closed pool admitted a client or terminal")
	}
	select {
	case <-current.Done():
	default:
		t.Fatal("live client survived shutdown")
	}
}
