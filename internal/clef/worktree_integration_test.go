package clef

import (
	"context"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

type testSyncClient struct {
	t       *testing.T
	conn    net.Conn
	writeMu sync.Mutex
	mu      sync.Mutex
	rpcWait map[string]chan *clefpb.RpcResponse
	deltas  []*clefpb.SyncDelta
	deltaCh chan *clefpb.SyncDelta
	done    chan struct{}
}

func startTestSyncClient(t *testing.T, conn net.Conn) *testSyncClient {
	t.Helper()
	c := &testSyncClient{
		t:       t,
		conn:    conn,
		rpcWait: make(map[string]chan *clefpb.RpcResponse),
		deltaCh: make(chan *clefpb.SyncDelta, 64),
		done:    make(chan struct{}),
	}
	go c.readLoop()
	return c
}

func (c *testSyncClient) readLoop() {
	defer close(c.done)
	for {
		kind, payload, err := bus.DecodeFrame(c.conn)
		if err != nil {
			return
		}
		if kind == bus.FrameKindRPCRes {
			var res clefpb.RpcResponse
			if proto.Unmarshal(payload, &res) == nil {
				c.mu.Lock()
				ch := c.rpcWait[res.GetReqId()]
				delete(c.rpcWait, res.GetReqId())
				c.mu.Unlock()
				if ch != nil {
					ch <- &res
				}
			}
			continue
		}
		if kind == bus.FrameKindSyncDelta {
			var delta clefpb.SyncDelta
			if proto.Unmarshal(payload, &delta) == nil {
				c.mu.Lock()
				c.deltas = append(c.deltas, &delta)
				c.mu.Unlock()
				select {
				case c.deltaCh <- &delta:
				default:
				}
			}
		}
	}
}

func (c *testSyncClient) close() {
	_ = c.conn.Close()
	<-c.done
}

func (c *testSyncClient) callRPC(reqID string, op clefpb.ClefOp, msg proto.Message) *clefpb.RpcResponse {
	c.t.Helper()
	var payload []byte
	if msg != nil {
		var err error
		payload, err = proto.Marshal(msg)
		if err != nil {
			c.t.Fatal(err)
		}
	}
	raw, err := proto.Marshal(&clefpb.RpcRequest{ReqId: reqID, Op: op, Payload: payload})
	if err != nil {
		c.t.Fatal(err)
	}
	ch := make(chan *clefpb.RpcResponse, 1)
	c.mu.Lock()
	c.rpcWait[reqID] = ch
	c.mu.Unlock()

	c.writeMu.Lock()
	encErr := bus.EncodeFrame(c.conn, bus.FrameKindRPCReq, raw)
	c.writeMu.Unlock()
	if encErr != nil {
		c.t.Fatalf("EncodeFrame rpc: %v", encErr)
	}
	select {
	case res := <-ch:
		return res
	case <-time.After(5 * time.Second):
		c.t.Fatalf("timed out waiting rpc response %s (%s)", reqID, op.String())
		return nil
	}
}

func (c *testSyncClient) waitDelta(topic clefpb.SyncTopic, op clefpb.SyncDeltaOp, timeout time.Duration) *clefpb.SyncDelta {
	c.t.Helper()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case d := <-c.deltaCh:
			if d.GetTopic() == topic && d.GetOp() == op {
				return d
			}
		case <-timer.C:
			c.t.Fatalf("timed out waiting for sync delta topic=%s op=%s", topic.String(), op.String())
			return nil
		}
	}
}

func initClefTestGitRepo(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "app.go"), []byte("package app\nfunc Hello() string { return \"v1\" }\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "test@solir.local"},
		{"config", "user.name", "Solir Test"},
		{"add", "app.go"},
		{"commit", "-m", "initial commit"},
	} {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}
}

func TestClefWorktreeLifecycleTrustDiffAndProjectPersistence(t *testing.T) {
	root := t.TempDir()
	solirHome := filepath.Join(root, "solir")
	userHome := filepath.Join(root, "home")
	repoDir := filepath.Join(root, "repo")
	for _, d := range []string{solirHome, userHome} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	initClefTestGitRepo(t, repoDir)

	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	toolMgr, err := tools.OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}

	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Bus:       bus.NewEventBus(64),
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	localSrv, localCliConn := net.Pipe()
	pairedSrv, pairedCliConn := net.Pipe()
	localDone := make(chan struct{})
	pairedDone := make(chan struct{})
	go func() {
		defer close(localDone)
		_ = gw.ServeStream(ctx, localSrv, PeerContext{
			Principal: auth.Principal{Kind: "local", Name: "Local Desktop"},
			Transport: "unix-socket",
		})
	}()
	go func() {
		defer close(pairedDone)
		_ = gw.ServeStream(ctx, pairedSrv, PeerContext{
			Principal:       auth.Principal{Kind: "paired", Name: "Paired Mobile"},
			DevicePubKeyHex: strings.Repeat("e", 64),
			Transport:       "iroh-p2p",
		})
	}()
	localClient := startTestSyncClient(t, localCliConn)
	pairedClient := startTestSyncClient(t, pairedCliConn)

	createProjRes := localClient.callRPC("proj-create", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name: "Demo Repo",
		Dir:  repoDir,
	})
	if !createProjRes.GetOk() {
		t.Fatalf("project create failed: %+v", createProjRes.GetError())
	}
	var proj clefpb.Project
	if err := proto.Unmarshal(createProjRes.GetPayload(), &proj); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		id  string
		op  clefpb.ClefOp
		msg proto.Message
	}{
		{"wt-remote-create", clefpb.ClefOp_CLEF_OP_WORKTREE_CREATE, &clefpb.WorktreeCreateRequest{ProjectId: proj.GetId(), Name: "remote-wt"}},
		{"wt-remote-delete", clefpb.ClefOp_CLEF_OP_WORKTREE_DELETE, &clefpb.WorktreeDeleteRequest{ProjectId: proj.GetId(), WorktreeId: "remote-wt", Force: true}},
	} {
		denied := pairedClient.callRPC(tc.id, tc.op, tc.msg)
		if denied.GetOk() ||
			denied.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
			denied.GetError().GetReason() != "ERR_NATIVE_HOST_REQUIRED" {
			t.Fatalf("expected paired device denied on %s, got %+v", tc.op.String(), denied)
		}
	}

	for _, op := range []clefpb.ClefOp{clefpb.ClefOp_CLEF_OP_WORKTREE_CREATE, clefpb.ClefOp_CLEF_OP_WORKTREE_DELETE} {
		if res := localClient.callRPC(op.String(), op, &clefpb.WorktreeCreateRequest{ProjectId: proj.GetId(), Name: "standalone"}); res.GetError().GetReason() != "WORKSPACE_PROTECTED" {
			t.Fatalf("unexpected worktree access %v", res)
		}
	}
	if err := os.WriteFile(filepath.Join(repoDir, "app.go"), []byte("package app\nfunc Hello() string { return \"v2-secret-sk-diff-999\" }\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "notes.txt"), []byte("line one\nline two\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gw.ApplyHostSecrets(map[string]string{"DIFF_SECRET": "sk-diff-999"}, nil)

	diffRes := localClient.callRPC("proj-diff", clefpb.ClefOp_CLEF_OP_PROJECT_DIFF, &clefpb.ProjectDiffRequest{
		ProjectId: proj.GetId(),
	})
	if !diffRes.GetOk() {
		t.Fatalf("project diff failed: %+v", diffRes.GetError())
	}
	var diffPB clefpb.ProjectDiffResponse
	if err := proto.Unmarshal(diffRes.GetPayload(), &diffPB); err != nil {
		t.Fatal(err)
	}
	if len(diffPB.GetFiles()) != 2 {
		t.Fatalf("expected 2 diff files, got %d: %+v", len(diffPB.GetFiles()), diffPB.GetFiles())
	}
	var sawAppPatch, sawNotesPatch bool
	for _, f := range diffPB.GetFiles() {
		if strings.Contains(f.GetPatch(), "sk-diff-999") {
			t.Fatalf("secret leaked in diff patch: %s", f.GetPatch())
		}
		if f.GetPath() == "app.go" && strings.Contains(f.GetPatch(), "diff --git") && strings.Contains(f.GetPatch(), "[REDACTED]") {
			sawAppPatch = true
		}
		if f.GetPath() == "notes.txt" && strings.Contains(f.GetPatch(), "+++ b/notes.txt") && f.GetAdded() == 2 {
			sawNotesPatch = true
		}
	}
	if !sawAppPatch || !sawNotesPatch {
		t.Fatalf("unexpected diff files: %+v", diffPB.GetFiles())
	}

	diffDelta := localClient.waitDelta(clefpb.SyncTopic_SYNC_TOPIC_DIFFS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_DIFF_UPDATED, 5*time.Second)
	var streamedDiff clefpb.ProjectDiffResponse
	if err := proto.Unmarshal(diffDelta.GetPayload(), &streamedDiff); err != nil {
		t.Fatal(err)
	}
	if streamedDiff.GetProjectId() != proj.GetId() || len(streamedDiff.GetFiles()) != 2 {
		t.Fatalf("unexpected streamed diff delta: %+v", &streamedDiff)
	}

	cancel()
	gw.syncSessionRuntimeSelection(proj.GetMainSessionId(), "codex", "model-x", "high")
	localClient.close()
	pairedClient.close()
	_ = localSrv.Close()
	_ = pairedSrv.Close()
	<-localDone
	<-pairedDone
	if err := gw.Close(); err != nil {
		t.Fatal(err)
	}

	gw2, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Bus:       bus.NewEventBus(32),
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw2.Close() }()

	toolID, model, effort, projectID := gw2.resolveA2uiTurnContext(proj.GetMainSessionId())
	if toolID != "codex" || model != "model-x" || effort != "high" || projectID != proj.GetId() {
		t.Fatalf("lost session execution preferences after restart: %q %q %q %q", toolID, model, effort, projectID)
	}
	boot, err := gw2.buildBootstrap()
	if err != nil {
		t.Fatal(err)
	}
	if len(boot.GetProjects()) != 1 || boot.GetProjects()[0].GetId() != proj.GetId() || boot.GetProjects()[0].GetDir() != proj.GetDir() {
		t.Fatalf("project missing after restart: %+v", boot.GetProjects())
	}
	if boot.GetProjects()[0].GetMainSessionId() != proj.GetMainSessionId() {
		t.Fatal("project lost its main session on restart")
	}
}

func TestSolirCodexBinOverridePreservesZeroSilentDiscovery(t *testing.T) {
	root := t.TempDir()
	solirHome := filepath.Join(root, "solir")
	userHome := filepath.Join(root, "home")
	customBinDir := filepath.Join(root, "codex-app")
	for _, d := range []string{solirHome, userHome, customBinDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	fakeCodex := filepath.Join(customBinDir, "codex")
	if err := os.WriteFile(fakeCodex, []byte("#!/bin/sh\necho codex-ok\n"), 0o700); err != nil {
		t.Fatal(err)
	}

	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	toolMgr, err := tools.OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Bus:       bus.NewEventBus(16),
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

	t.Setenv("SOLIR_CODEX_BIN", "")
	if got := gw.resolveToolBinary("codex"); got != "" {
		t.Fatalf("expected no silent codex binary when DiscoveryAccess=false and SOLIR_CODEX_BIN unset, got %q", got)
	}

	t.Setenv("SOLIR_CODEX_BIN", fakeCodex)
	if got := gw.resolveToolBinary("codex"); got != fakeCodex {
		t.Fatalf("expected SOLIR_CODEX_BIN %q resolved, got %q", fakeCodex, got)
	}
	if policy.Snapshot().Discovery.AllowPathScan || policy.Snapshot().Discovery.AllowAuthCheck {
		t.Fatal("SOLIR_CODEX_BIN must not flip DiscoveryAccess on")
	}

	protectedCodex := filepath.Join(userHome, ".ssh", "codex")
	if err := os.MkdirAll(filepath.Dir(protectedCodex), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(protectedCodex, []byte("#!/bin/sh\necho bad\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SOLIR_CODEX_BIN", protectedCodex)
	if got := gw.resolveToolBinary("codex"); got != "" {
		t.Fatalf("expected protected path SOLIR_CODEX_BIN rejected, got %q", got)
	}
}
