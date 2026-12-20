package clef

import (
	"bytes"
	"context"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

type spyScriptSandboxDriver struct {
	inner        sandbox.Driver
	prepareCalls atomic.Int32
}

func (d *spyScriptSandboxDriver) Kind() sandbox.DriverKind {
	return d.inner.Kind()
}

func (d *spyScriptSandboxDriver) Prepare(ctx context.Context, spec sandbox.ExecSpec) (*sandbox.PreparedCmd, error) {
	d.prepareCalls.Add(1)
	return d.inner.Prepare(ctx, spec)
}

func newWave2BGateway(t *testing.T, driver sandbox.Driver) (*Gateway, string) {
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
		Driver:    driver,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = gw.Close()
	})
	return gw, userHome
}

func invokePeerOp(t *testing.T, gw *Gateway, peer PeerContext, op clefpb.ClefOp, reqMsg proto.Message) (proto.Message, error) {
	t.Helper()
	return invokeKeyedPeerOp(t, gw, peer, op, reqMsg, "")
}

func invokeKeyedPeerOp(t *testing.T, gw *Gateway, peer PeerContext, op clefpb.ClefOp, reqMsg proto.Message, key string) (proto.Message, error) {
	t.Helper()
	var payload []byte
	if reqMsg != nil {
		raw, err := proto.Marshal(reqMsg)
		if err != nil {
			t.Fatal(err)
		}
		payload = raw
	}
	handler, ok := gw.handlers[op]
	if !ok {
		t.Fatalf("missing handler for op %s", op.String())
	}
	return handler(context.Background(), &peerConn{peer: peer}, &clefpb.RpcRequest{
		ReqId: "req-wave2b", IdempotencyKey: key,
		Op:      op,
		Payload: payload,
	})
}

func initWave2BGitRepo(t *testing.T, dir string) {
	t.Helper()
	ctx := context.Background()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("initial\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "test@solir.local"},
		{"config", "user.name", "Solir Test"},
		{"add", "README.md"},
		{"commit", "-m", "init"},
	} {
		if out, err := projects.RunGit(ctx, dir, args...); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, out)
		}
	}
}

func TestWave2BAllHandlersRegisteredAndTrustMatrixEnforced(t *testing.T) {
	gw, _ := newWave2BGateway(t, nil)
	pairedOps := []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_GIT_STATUS,
		clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_GET,
		clefpb.ClefOp_CLEF_OP_PORTS_LIST,
		clefpb.ClefOp_CLEF_OP_GITHUB_PR_STATUS,
	}
	localOnlyOps := []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_PROJECT_CREATE_DIR,
		clefpb.ClefOp_CLEF_OP_PROJECT_RENAME_PATH,
		clefpb.ClefOp_CLEF_OP_PROJECT_DELETE_PATH,
		clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE,
		clefpb.ClefOp_CLEF_OP_GIT_DISCARD,
		clefpb.ClefOp_CLEF_OP_GIT_COMMIT,
		clefpb.ClefOp_CLEF_OP_GIT_BRANCHES,
		clefpb.ClefOp_CLEF_OP_GIT_STASH,
		clefpb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC,
		clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_RUN_SCRIPT,
		clefpb.ClefOp_CLEF_OP_PORTS_KILL,
		clefpb.ClefOp_CLEF_OP_GITHUB_PR_CREATE,
	}
	mobilePeer := PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: strings.Repeat("c", 64)}
	localPeer := PeerContext{Transport: "unix-socket"}

	for _, op := range pairedOps {
		if _, ok := gw.handlers[op]; !ok {
			t.Fatalf("missing handler for %s", op.String())
		}
		if _, _, _, ok := AuthorizeOp(mobilePeer, op); !ok {
			t.Fatalf("expected paired mobile allowed on %s", op.String())
		}
		if _, _, _, ok := AuthorizeOp(localPeer, op); !ok {
			t.Fatalf("expected local IPC allowed on %s", op.String())
		}
	}
	for _, op := range localOnlyOps {
		if _, ok := gw.handlers[op]; !ok {
			t.Fatalf("missing handler for %s", op.String())
		}
		if code, _, _, ok := AuthorizeOp(mobilePeer, op); ok || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED {
			t.Fatalf("expected paired mobile denied on %s, got ok=%v code=%v", op.String(), ok, code)
		}
		if _, _, _, ok := AuthorizeOp(localPeer, op); !ok {
			t.Fatalf("expected local IPC allowed on %s", op.String())
		}
		if _, err := invokePeerOp(t, gw, mobilePeer, op, nil); err == nil {
			t.Fatalf("expected defense-in-depth handler denial for remote peer on %s", op.String())
		}
	}
}

func TestReadFileBinaryIntactAndWorkspacePathMutations(t *testing.T) {
	gw, userHome := newWave2BGateway(t, nil)
	projDir := filepath.Join(userHome, "workspace-files")
	if err := os.MkdirAll(projDir, 0o755); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-files"] = &clefpb.Project{Id: "proj-files", Name: "Files", Dir: projDir}
	gw.stateMu.Unlock()

	secretToken := "sk-super-secret-token-987654"
	gw.ApplyHostSecrets(map[string]string{"DEMO_SECRET": secretToken}, nil)

	textPath := filepath.Join(projDir, "notes.txt")
	if err := os.WriteFile(textPath, []byte("token="+secretToken+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	pngBytes := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00, 0x00}, []byte(secretToken)...)
	if err := os.WriteFile(filepath.Join(projDir, "diagram.png"), pngBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	localPeer := PeerContext{Transport: "unix-socket"}
	txtMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &clefpb.ReadFileRequest{
		ProjectId: "proj-files",
		RelPath:   "notes.txt",
	})
	if err != nil {
		t.Fatalf("read text file: %v", err)
	}
	txtResp := txtMsg.(*clefpb.ReadFileResponse)
	if txtResp.GetIsBinary() || !strings.Contains(txtResp.GetContent(), "[REDACTED]") || strings.Contains(txtResp.GetContent(), secretToken) {
		t.Fatalf("expected scrubbed text response, got %+v", txtResp)
	}
	if txtResp.GetTotalSize() != int64(len("token="+secretToken+"\n")) || txtResp.GetTruncated() {
		t.Fatalf("unexpected text metadata: %+v", txtResp)
	}

	binMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &clefpb.ReadFileRequest{
		ProjectId: "proj-files",
		RelPath:   "diagram.png",
	})
	if err != nil {
		t.Fatalf("read binary file: %v", err)
	}
	scrubbedBin := gw.scrubber.ScrubProto(binMsg).(*clefpb.ReadFileResponse)
	if !scrubbedBin.GetIsBinary() || scrubbedBin.GetMediaType() != "image/png" || scrubbedBin.GetContent() != "" {
		t.Fatalf("unexpected binary metadata: %+v", scrubbedBin)
	}
	if !bytes.Equal(scrubbedBin.GetRawBytes(), pngBytes) {
		t.Fatalf("binary RawBytes must never be scrubbed or altered")
	}

	bigBytes := bytes.Repeat([]byte{0x25, 0x50, 0x44, 0x46, 0x00}, (9<<20)/5)
	if err := os.WriteFile(filepath.Join(projDir, "large.pdf"), bigBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	bigMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_READ_FILE, &clefpb.ReadFileRequest{
		ProjectId: "proj-files",
		RelPath:   "large.pdf",
	})
	if err != nil {
		t.Fatalf("read large pdf: %v", err)
	}
	bigResp := bigMsg.(*clefpb.ReadFileResponse)
	if !bigResp.GetIsBinary() || !bigResp.GetTruncated() || int64(len(bigResp.GetRawBytes())) != maxBinaryFileReadBytes || bigResp.GetTotalSize() != int64(len(bigBytes)) {
		t.Fatalf("expected 8MiB cap on binary file, got len=%d total=%d truncated=%v", len(bigResp.GetRawBytes()), bigResp.GetTotalSize(), bigResp.GetTruncated())
	}

	workDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(workDir, "notes.txt"), []byte("copy"), 0600); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.sessionsMeta["files-copy"] = &clefpb.Session{Id: "files-copy", ProjectId: "proj-files", WorktreeMode: "worktree", WorktreePath: workDir}
	gw.stateMu.Unlock()
	mkMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE_DIR, &clefpb.ProjectCreateDirRequest{
		ProjectId: "proj-files", SessionId: "files-copy",
		RelPath: "nested/dir",
	})
	if err != nil || !mkMsg.(*clefpb.ProjectPathMutationResponse).GetOk() {
		t.Fatalf("create dir failed: msg=%+v err=%v", mkMsg, err)
	}
	renMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_RENAME_PATH, &clefpb.ProjectRenamePathRequest{
		ProjectId: "proj-files", SessionId: "files-copy",
		OldPath: "notes.txt",
		NewPath: "nested/dir/renamed.txt",
	})
	if err != nil || renMsg.(*clefpb.ProjectPathMutationResponse).GetRelPath() != "nested/dir/renamed.txt" {
		t.Fatalf("rename path failed: msg=%+v err=%v", renMsg, err)
	}
	delMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_DELETE_PATH, &clefpb.ProjectDeletePathRequest{
		ProjectId: "proj-files", SessionId: "files-copy",
		RelPath: "nested/dir/renamed.txt",
	})
	if err != nil || !delMsg.(*clefpb.ProjectPathMutationResponse).GetOk() {
		t.Fatalf("delete path failed: msg=%+v err=%v", delMsg, err)
	}
	if _, err := os.Stat(filepath.Join(workDir, "nested", "dir", "renamed.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected deleted file gone, err=%v", err)
	}
}

func TestClefGitHandlersAndWorktreeRouting(t *testing.T) {
	gw, userHome := newWave2BGateway(t, nil)
	repoDir := filepath.Join(userHome, "git-repo")
	wtDir := filepath.Join(userHome, "git-wt")
	initWave2BGitRepo(t, repoDir)
	if out, err := projects.RunGit(context.Background(), repoDir, "worktree", "add", "-b", "solir/wt-1", wtDir, "HEAD"); err != nil {
		t.Fatalf("worktree add: %v (%s)", err, out)
	}

	gw.stateMu.Lock()
	gw.projectsMeta["proj-git"] = &clefpb.Project{Id: "proj-git", Name: "Repo", Dir: repoDir}
	gw.sessionsMeta["sess-wt"] = &clefpb.Session{Id: "sess-wt", ProjectId: "proj-git", WorktreeMode: "worktree", WorktreePath: wtDir}
	gw.stateMu.Unlock()

	if err := os.WriteFile(filepath.Join(wtDir, "wt-only.txt"), []byte("from worktree\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	localPeer := PeerContext{Transport: "unix-socket"}

	wtStatusMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GIT_STATUS, &clefpb.GitStatusRequest{
		ProjectId: "proj-git",
		SessionId: "sess-wt",
	})
	if err != nil {
		t.Fatalf("git status worktree: %v", err)
	}
	wtStatus := wtStatusMsg.(*clefpb.GitStatusResponse)
	if !wtStatus.GetIsGitRepo() || wtStatus.GetBranch() != "solir/wt-1" || len(wtStatus.GetFiles()) != 1 {
		t.Fatalf("expected worktree status on solir/wt-1 with 1 file, got %+v", wtStatus)
	}

	stageMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GIT_STAGE_UNSTAGE, &clefpb.GitStageUnstageRequest{
		ProjectId: "proj-git",
		SessionId: "sess-wt",
		Paths:     []string{"wt-only.txt"},
		Stage:     true,
	})
	if err != nil {
		t.Fatalf("git stage: %v", err)
	}
	if files := stageMsg.(*clefpb.GitStatusResponse).GetFiles(); len(files) == 0 || files[0].GetStagedCode() != "A" {
		t.Fatalf("expected staged A file, got %+v", stageMsg)
	}

	commitMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GIT_COMMIT, &clefpb.GitCommitRequest{
		ProjectId: "proj-git",
		SessionId: "sess-wt",
		Message:   "commit in worktree",
	})
	if err != nil {
		t.Fatalf("git commit: %v", err)
	}
	if commitMsg.(*clefpb.GitCommitResponse).GetCommitSha() == "" {
		t.Fatalf("expected non-empty commit sha")
	}

	_, err = invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GIT_BRANCHES, &clefpb.GitBranchesRequest{
		ProjectId:  "proj-git",
		Action:     "delete",
		BranchName: "solir/wt-1",
	})
	if err == nil || !strings.Contains(err.Error(), "isolated thread") {
		t.Fatalf("branch deletion from project root must be denied: %v", err)
	}

	logMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GIT_LOG_AND_SYNC, &clefpb.GitLogAndSyncRequest{
		ProjectId: "proj-git",
		SessionId: "sess-wt",
		Action:    "log",
		Limit:     5,
	})
	if err != nil {
		t.Fatalf("git log: %v", err)
	}
	if len(logMsg.(*clefpb.GitLogAndSyncResponse).GetCommits()) != 2 {
		t.Fatalf("expected 2 commits in worktree log, got %+v", logMsg)
	}

	if err := os.WriteFile(filepath.Join(wtDir, "wt-only.txt"), []byte("modified in wt\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	stashPushMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GIT_STASH, &clefpb.GitStashRequest{
		ProjectId: "proj-git",
		SessionId: "sess-wt",
		Action:    "push",
		Message:   "wt stash",
	})
	if err != nil || len(stashPushMsg.(*clefpb.GitStashResponse).GetEntries()) != 1 {
		t.Fatalf("git stash push: msg=%+v err=%v", stashPushMsg, err)
	}
	if _, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GIT_STASH, &clefpb.GitStashRequest{
		ProjectId: "proj-git",
		SessionId: "sess-wt",
		Action:    "pop",
	}); err != nil {
		t.Fatalf("git stash pop: %v", err)
	}
	discardMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GIT_DISCARD, &clefpb.GitDiscardRequest{
		ProjectId: "proj-git",
		SessionId: "sess-wt",
		Paths:     []string{"wt-only.txt"},
	})
	if err != nil || len(discardMsg.(*clefpb.GitStatusResponse).GetFiles()) != 0 {
		t.Fatalf("git discard: msg=%+v err=%v", discardMsg, err)
	}
}

func TestProjectConfigTrustGateSandboxExecutionAndDriftDetection(t *testing.T) {
	spyDriver := &spyScriptSandboxDriver{inner: sandbox.NewDefaultDriver()}
	gw, userHome := newWave2BGateway(t, spyDriver)
	projDir := filepath.Join(userHome, "yaml-proj")
	if err := os.MkdirAll(projDir, 0o755); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-yaml"] = &clefpb.Project{Id: "proj-yaml", Name: "YAML", Dir: projDir}
	gw.stateMu.Unlock()

	secretVal := "sk-script-secret-999999"
	gw.ApplyHostSecrets(map[string]string{"SCRIPT_SECRET": secretVal}, nil)

	yamlPath := filepath.Join(projDir, "solir.yaml")
	yamlV1 := "setup:\n  - name: bootstrap\n    command: echo setup-ok-" + secretVal + "\nports:\n  - 3000\ndefaults:\n  cli: codex\n  model: gpt-5\n  profile: work\n"
	if err := os.WriteFile(yamlPath, []byte(yamlV1), 0o600); err != nil {
		t.Fatal(err)
	}

	localPeer := PeerContext{Transport: "unix-socket"}
	cfgMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_GET, &clefpb.ProjectConfigGetRequest{
		ProjectId: "proj-yaml",
	})
	if err != nil {
		t.Fatalf("config get: %v", err)
	}
	cfgResp := cfgMsg.(*clefpb.ProjectConfigResponse)
	if !cfgResp.GetFound() || len(cfgResp.GetSetupScripts()) != 1 || cfgResp.GetSetupScripts()[0].GetTrusted() {
		t.Fatalf("expected untrusted setup script before approval, got %+v", cfgResp)
	}

	scriptDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(scriptDir, "solir.yaml"), []byte(yamlV1), 0600); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.sessionsMeta["script-copy"] = &clefpb.Session{Id: "script-copy", ProjectId: "proj-yaml", WorktreeMode: "worktree", WorktreePath: scriptDir}
	gw.stateMu.Unlock()
	blockedMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_RUN_SCRIPT, &clefpb.ProjectConfigRunScriptRequest{
		ProjectId: "proj-yaml", SessionId: "script-copy",
		Phase:        "setup",
		ScriptName:   "bootstrap",
		ApproveTrust: false,
	})
	if err != nil {
		t.Fatalf("run untrusted script: %v", err)
	}
	blockedResp := blockedMsg.(*clefpb.ProjectConfigRunScriptResponse)
	if !blockedResp.GetBlockedUntrusted() || spyDriver.prepareCalls.Load() != 0 {
		t.Fatalf("expected blocked untrusted script with 0 driver calls, got resp=%+v calls=%d", blockedResp, spyDriver.prepareCalls.Load())
	}

	approvedMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_RUN_SCRIPT, &clefpb.ProjectConfigRunScriptRequest{
		ProjectId: "proj-yaml", SessionId: "script-copy",
		Phase:        "setup",
		ScriptName:   "bootstrap",
		ApproveTrust: true,
	})
	if err != nil {
		t.Fatalf("run approved script: %v", err)
	}
	approvedResp := approvedMsg.(*clefpb.ProjectConfigRunScriptResponse)
	if approvedResp.GetBlockedUntrusted() || approvedResp.GetExitCode() != 0 || spyDriver.prepareCalls.Load() != 1 {
		t.Fatalf("expected sandboxed execution after trust approval, got resp=%+v calls=%d", approvedResp, spyDriver.prepareCalls.Load())
	}
	if !strings.Contains(approvedResp.GetStdout(), "setup-ok-[REDACTED]") || strings.Contains(approvedResp.GetStdout(), secretVal) {
		t.Fatalf("expected scrubbed stdout, got %q", approvedResp.GetStdout())
	}

	cfgAfterMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_GET, &clefpb.ProjectConfigGetRequest{
		ProjectId: "proj-yaml",
	})
	if err != nil {
		t.Fatal(err)
	}
	if scripts := cfgAfterMsg.(*clefpb.ProjectConfigResponse).GetSetupScripts(); len(scripts) == 0 || !scripts[0].GetTrusted() {
		t.Fatalf("expected script trusted in ProjectConfigGetResponse after approval")
	}

	yamlV2 := "setup:\n  - name: bootstrap\n    command: echo tampered-command\n"
	if err := os.WriteFile(filepath.Join(scriptDir, "solir.yaml"), []byte(yamlV2), 0o600); err != nil {
		t.Fatal(err)
	}
	driftMsg, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PROJECT_CONFIG_RUN_SCRIPT, &clefpb.ProjectConfigRunScriptRequest{
		ProjectId: "proj-yaml", SessionId: "script-copy",
		Phase:        "setup",
		ScriptName:   "bootstrap",
		ApproveTrust: false,
	})
	if err != nil {
		t.Fatalf("run modified script: %v", err)
	}
	if !driftMsg.(*clefpb.ProjectConfigRunScriptResponse).GetBlockedUntrusted() || spyDriver.prepareCalls.Load() != 1 {
		t.Fatalf("expected modified script hash blocked without re-execution, got resp=%+v calls=%d", driftMsg, spyDriver.prepareCalls.Load())
	}
}

func TestClefPortsListAndKillProtectionAndGitHubPRValidation(t *testing.T) {
	gw, userHome := newWave2BGateway(t, nil)
	projDir := filepath.Join(userHome, "ports-proj")
	if err := os.MkdirAll(projDir, 0o755); err != nil {
		t.Fatal(err)
	}
	gw.stateMu.Lock()
	gw.projectsMeta["proj-ports"] = &clefpb.Project{Id: "proj-ports", Name: "Ports", Dir: projDir}
	gw.stateMu.Unlock()

	localPeer := PeerContext{Transport: "unix-socket", PeerPID: 424242}
	if _, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PORTS_KILL, &clefpb.PortsKillRequest{
		Pid: clampInt32(os.Getpid()),
	}); err == nil {
		t.Fatalf("expected refusal when killing daemon pid")
	}
	if _, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_PORTS_KILL, &clefpb.PortsKillRequest{
		Pid: 424242,
	}); err == nil {
		t.Fatalf("expected refusal when killing connected peer pid")
	}

	if runtime.GOOS == "darwin" || runtime.GOOS == "linux" {
		assertLiveListenerInPortsList(t, gw, localPeer)
	}

	if _, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GITHUB_PR_CREATE, &clefpb.GitHubPullRequestCreateRequest{
		ProjectId: "proj-ports",
		Title:     "   ",
	}); err == nil {
		t.Fatalf("expected error on empty PR title")
	}
	if _, err := invokePeerOp(t, gw, localPeer, clefpb.ClefOp_CLEF_OP_GITHUB_PR_STATUS, &clefpb.GitHubPullRequestStatusRequest{
		ProjectId: "proj-ports",
	}); err != nil {
		t.Fatalf("github pr status: %v", err)
	}
}

func assertLiveListenerInPortsList(t *testing.T, gw *Gateway, peer PeerContext) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()
	port := ln.Addr().(*net.TCPAddr).Port

	listMsg, err := invokePeerOp(t, gw, peer, clefpb.ClefOp_CLEF_OP_PORTS_LIST, &clefpb.PortsListRequest{})
	if err != nil {
		t.Fatalf("ports list: %v", err)
	}
	for _, p := range listMsg.(*clefpb.PortsListResponse).GetPorts() {
		if int(p.GetPort()) == port && int(p.GetPid()) == os.Getpid() && p.GetOwnedBySolir() {
			return
		}
	}
	t.Fatalf("expected live port %d owned by solir in ports list", port)
}
