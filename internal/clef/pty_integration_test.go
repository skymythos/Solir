package clef

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type testClefClient struct {
	t        *testing.T
	conn     net.Conn
	writeMu  sync.Mutex
	mu       sync.Mutex
	rpcWait  map[string]chan *clefpb.RpcResponse
	ptyOut   map[string]*strings.Builder
	ptyPulse chan struct{}
	done     chan struct{}
}

func startTestClefClient(t *testing.T, conn net.Conn) *testClefClient {
	t.Helper()
	c := &testClefClient{
		t:        t,
		conn:     conn,
		rpcWait:  make(map[string]chan *clefpb.RpcResponse),
		ptyOut:   make(map[string]*strings.Builder),
		ptyPulse: make(chan struct{}, 128),
		done:     make(chan struct{}),
	}
	go c.readLoop()
	return c
}

func (c *testClefClient) readLoop() {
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
		if kind == bus.FrameKindPTYChunk {
			id, data, decErr := bus.DecodeBinaryChunk(payload)
			if decErr == nil {
				c.mu.Lock()
				b := c.ptyOut[id]
				if b == nil {
					b = &strings.Builder{}
					c.ptyOut[id] = b
				}
				b.Write(data)
				c.mu.Unlock()
				select {
				case c.ptyPulse <- struct{}{}:
				default:
				}
			}
		}
	}
}

func (c *testClefClient) close() {
	_ = c.conn.Close()
	<-c.done
}

func (c *testClefClient) callRPC(reqID string, op clefpb.ClefOp, msg proto.Message) *clefpb.RpcResponse {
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

func (c *testClefClient) sendPTYStdin(sessionID string, data []byte) {
	c.t.Helper()
	chunk, err := bus.EncodeBinaryChunk(sessionID, data)
	if err != nil {
		c.t.Fatal(err)
	}
	c.writeMu.Lock()
	encErr := bus.EncodeFrame(c.conn, bus.FrameKindPTYChunk, chunk)
	c.writeMu.Unlock()
	if encErr != nil {
		c.t.Fatalf("EncodeFrame pty chunk: %v", encErr)
	}
}

func (c *testClefClient) ptyOutput(sessionID string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	b := c.ptyOut[sessionID]
	if b == nil {
		return ""
	}
	return b.String()
}

func (c *testClefClient) waitPTYContains(sessionID, substr string, timeout time.Duration) string {
	c.t.Helper()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		cur := c.ptyOutput(sessionID)
		if strings.Contains(cur, substr) {
			return cur
		}
		select {
		case <-c.ptyPulse:
		case <-timer.C:
			c.t.Fatalf("timed out waiting for %q in pty %s; got:\n%s", substr, sessionID, cur)
		}
	}
}

func TestClefPTYDualLaneStreamingAndIsolationOverUDS(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix pty integration test")
	}
	solirHome := t.TempDir()
	userHome := t.TempDir()
	workspace := filepath.Join(t.TempDir(), "workspace")
	sshDir := filepath.Join(userHome, ".ssh")
	for _, d := range []string{workspace, sshDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	sshKey := filepath.Join(sshDir, "id_ed25519")
	if err := os.WriteFile(sshKey, []byte("TOP-SECRET-KEY-UDS"), 0o600); err != nil {
		t.Fatal(err)
	}

	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Bus:       bus.NewEventBus(32),
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

	const liveSecret = "sk-pty-live-secret-12345"
	gw.ApplyHostSecrets(map[string]string{"PTY_TEST_KEY": liveSecret}, nil)

	sockDir, err := os.MkdirTemp("/tmp", "clef-pty-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(sockDir) }()
	sockPath := filepath.Join(sockDir, "p.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()

	ctx, cancel := context.WithCancel(context.Background())
	localServeDone := make(chan struct{})
	go func() {
		defer close(localServeDone)
		conn, aErr := ln.Accept()
		if aErr != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_ = gw.ServeStream(ctx, conn, PeerContext{
			Principal: auth.Principal{Kind: "local", Name: "Local Desktop"},
			Transport: "unix-socket",
		})
	}()

	udsConn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	localClient := startTestClefClient(t, udsConn)

	pairedServer, pairedClientConn := net.Pipe()
	pairedServeDone := make(chan struct{})
	go func() {
		defer close(pairedServeDone)
		_ = gw.ServeStream(ctx, pairedServer, PeerContext{
			Principal:       auth.Principal{Kind: "paired", Name: "Paired Mobile"},
			DevicePubKeyHex: strings.Repeat("c", 64),
			Transport:       "iroh-p2p",
		})
	}()
	pairedClient := startTestClefClient(t, pairedClientConn)

	defer func() {
		cancel()
		localClient.close()
		pairedClient.close()
		_ = pairedServer.Close()
		<-localServeDone
		<-pairedServeDone
	}()

	spawnSBRes := localClient.callRPC("pty-sb-spawn", clefpb.ClefOp_CLEF_OP_PTY_SPAWN, &clefpb.PtySpawnRequest{
		SessionId: "pty-sb-1",
		ProjectId: "proj-1",
		Cwd:       workspace,
		Profile:   clefpb.PtyProfile_PTY_PROFILE_SANDBOXED,
		Cols:      80,
		Rows:      24,
		Shell:     "/bin/sh",
	})
	if !spawnSBRes.GetOk() {
		t.Fatalf("spawn sandboxed pty failed: %+v", spawnSBRes.GetError())
	}
	var sbSpawn clefpb.PtySpawnResponse
	if err := proto.Unmarshal(spawnSBRes.GetPayload(), &sbSpawn); err != nil {
		t.Fatal(err)
	}
	if sbSpawn.GetSession().GetProfile() != clefpb.PtyProfile_PTY_PROFILE_SANDBOXED ||
		!sbSpawn.GetSession().GetRunning() ||
		!sbSpawn.GetSession().GetSandboxAutoAllow() {
		t.Fatalf("unexpected sandboxed spawn response: %+v", sbSpawn.GetSession())
	}

	localClient.sendPTYStdin("pty-sb-1", []byte("printf 'hello-%s "+liveSecret+"\\n' pty-ok\n"))
	sbOut := localClient.waitPTYContains("pty-sb-1", "hello-pty-ok [REDACTED]", 5*time.Second)
	if strings.Contains(sbOut, liveSecret) {
		t.Fatalf("secret leaked over 0x31 pty frame: %q", sbOut)
	}

	if runtime.GOOS == "darwin" {
		if _, statErr := os.Stat("/usr/bin/sandbox-exec"); statErr == nil {
			localClient.sendPTYStdin("pty-sb-1", []byte("cat '"+sshKey+"' >/dev/null 2>&1 && printf 'SSH_%s\\n' LEAK_BAD || printf 'SSH_%s\\n' DENIED_OK\n"))
			deniedOut := localClient.waitPTYContains("pty-sb-1", "SSH_DENIED_OK", 5*time.Second)
			if strings.Contains(deniedOut, "TOP-SECRET-KEY-UDS") || strings.Contains(deniedOut, "SSH_LEAK_BAD") {
				t.Fatalf("seatbelt failed inside 0x31 sandboxed pty:\n%s", deniedOut)
			}
		}
	}

	resizeRes := localClient.callRPC("pty-sb-resize", clefpb.ClefOp_CLEF_OP_PTY_RESIZE, &clefpb.PtyResizeRequest{
		SessionId: "pty-sb-1",
		Cols:      100,
		Rows:      32,
	})
	if !resizeRes.GetOk() {
		t.Fatalf("resize failed: %+v", resizeRes.GetError())
	}
	var resized clefpb.PtyResizeResponse
	if err := proto.Unmarshal(resizeRes.GetPayload(), &resized); err != nil {
		t.Fatal(err)
	}
	if resized.GetSession().GetCols() != 100 || resized.GetSession().GetRows() != 32 {
		t.Fatalf("unexpected resized session: %+v", resized.GetSession())
	}

	spawnHostRes := localClient.callRPC("pty-host-spawn", clefpb.ClefOp_CLEF_OP_PTY_SPAWN, &clefpb.PtySpawnRequest{
		SessionId: "pty-host-1",
		ProjectId: "proj-1",
		Cwd:       workspace,
		Profile:   clefpb.PtyProfile_PTY_PROFILE_HOST_SHELL,
		Cols:      80,
		Rows:      24,
		Shell:     "/bin/sh",
	})
	if !spawnHostRes.GetOk() {
		t.Fatalf("spawn host_shell pty failed: %+v", spawnHostRes.GetError())
	}
	var hostSpawn clefpb.PtySpawnResponse
	if err := proto.Unmarshal(spawnHostRes.GetPayload(), &hostSpawn); err != nil {
		t.Fatal(err)
	}
	if hostSpawn.GetSession().GetProfile() != clefpb.PtyProfile_PTY_PROFILE_HOST_SHELL ||
		hostSpawn.GetSession().GetSandboxAutoAllow() {
		t.Fatalf("unexpected host_shell spawn response: %+v", hostSpawn.GetSession())
	}

	localListRes := localClient.callRPC("pty-list-local", clefpb.ClefOp_CLEF_OP_PTY_LIST, &clefpb.PtyListRequest{})
	if !localListRes.GetOk() {
		t.Fatalf("local pty list failed: %+v", localListRes.GetError())
	}
	var localList clefpb.PtyListResponse
	if err := proto.Unmarshal(localListRes.GetPayload(), &localList); err != nil {
		t.Fatal(err)
	}
	if len(localList.GetSessions()) != 2 {
		t.Fatalf("expected 2 local pty sessions, got %d", len(localList.GetSessions()))
	}

	pairedListRes := pairedClient.callRPC("pty-list-paired", clefpb.ClefOp_CLEF_OP_PTY_LIST, &clefpb.PtyListRequest{})
	if !pairedListRes.GetOk() {
		t.Fatalf("paired pty list failed: %+v", pairedListRes.GetError())
	}
	var pairedList clefpb.PtyListResponse
	if err := proto.Unmarshal(pairedListRes.GetPayload(), &pairedList); err != nil {
		t.Fatal(err)
	}
	if len(pairedList.GetSessions()) != 1 || pairedList.GetSessions()[0].GetSessionId() != "pty-sb-1" {
		t.Fatalf("paired peer must receive 0 host_shell sessions, got %+v", pairedList.GetSessions())
	}

	for _, tc := range []struct {
		id  string
		op  clefpb.ClefOp
		msg proto.Message
	}{
		{"remote-spawn", clefpb.ClefOp_CLEF_OP_PTY_SPAWN, &clefpb.PtySpawnRequest{Cwd: workspace, Profile: clefpb.PtyProfile_PTY_PROFILE_HOST_SHELL}},
		{"remote-resize", clefpb.ClefOp_CLEF_OP_PTY_RESIZE, &clefpb.PtyResizeRequest{SessionId: "pty-host-1", Cols: 90, Rows: 30}},
		{"remote-kill", clefpb.ClefOp_CLEF_OP_PTY_KILL, &clefpb.PtyKillRequest{SessionId: "pty-host-1"}},
	} {
		denied := pairedClient.callRPC(tc.id, tc.op, tc.msg)
		if denied.GetOk() ||
			denied.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
			denied.GetError().GetReason() != "ERR_NATIVE_HOST_REQUIRED" {
			t.Fatalf("expected PERMISSION_DENIED/ERR_NATIVE_HOST_REQUIRED for paired %s, got %+v", tc.op.String(), denied)
		}
	}

	pairedClient.sendPTYStdin("pty-host-1", []byte("printf 'REMOTE_HOST_INJECT\\n'\n"))
	pairedClient.sendPTYStdin("pty-sb-1", []byte("printf 'REMOTE_SB_INJECT\\n'\n"))

	localClient.sendPTYStdin("pty-host-1", []byte("printf 'HOST_%s\\n' LOCAL_ONLY_MARKER\n"))
	hostOut := localClient.waitPTYContains("pty-host-1", "HOST_LOCAL_ONLY_MARKER", 5*time.Second)
	if strings.Contains(hostOut, "REMOTE_HOST_INJECT") {
		t.Fatalf("paired remote 0x31 stdin reached host_shell:\n%s", hostOut)
	}

	localClient.sendPTYStdin("pty-sb-1", []byte("printf 'SB_%s\\n' LOCAL_SENTINEL\n"))
	sbCheck := localClient.waitPTYContains("pty-sb-1", "SB_LOCAL_SENTINEL", 5*time.Second)
	if strings.Contains(sbCheck, "REMOTE_SB_INJECT") {
		t.Fatalf("paired remote 0x31 stdin reached sandboxed pty:\n%s", sbCheck)
	}
	if pairedHostOut := pairedClient.ptyOutput("pty-host-1"); pairedHostOut != "" {
		t.Fatalf("host_shell output leaked over 0x31 to paired peer: %q", pairedHostOut)
	}

	if got := gw.PTYAgentView().List(""); len(got) != 1 || got[0].SessionID != "pty-sb-1" {
		t.Fatalf("gateway PTYAgentView exposed host_shell: %+v", got)
	}

	for _, id := range []string{"pty-sb-1", "pty-host-1"} {
		killRes := localClient.callRPC("kill-"+id, clefpb.ClefOp_CLEF_OP_PTY_KILL, &clefpb.PtyKillRequest{SessionId: id})
		if !killRes.GetOk() {
			t.Fatalf("kill %s failed: %+v", id, killRes.GetError())
		}
		var kr clefpb.PtyKillResponse
		if err := proto.Unmarshal(killRes.GetPayload(), &kr); err != nil {
			t.Fatal(err)
		}
		if !kr.GetKilled() || kr.GetSessionId() != id {
			t.Fatalf("unexpected kill response for %s: %+v", id, &kr)
		}
	}

	afterKillRes := localClient.callRPC("pty-list-empty", clefpb.ClefOp_CLEF_OP_PTY_LIST, &clefpb.PtyListRequest{})
	var emptyList clefpb.PtyListResponse
	if err := proto.Unmarshal(afterKillRes.GetPayload(), &emptyList); err != nil {
		t.Fatal(err)
	}
	if len(emptyList.GetSessions()) != 0 {
		t.Fatalf("expected 0 sessions after killing both, got %d", len(emptyList.GetSessions()))
	}
}

func TestClefBrowserActionEnforcesLocalHostOnlyAndURLGuardrails(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Bus:       bus.NewEventBus(16),
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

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
			DevicePubKeyHex: strings.Repeat("d", 64),
			Transport:       "iroh-p2p",
		})
	}()
	localClient := startTestClefClient(t, localCliConn)
	pairedClient := startTestClefClient(t, pairedCliConn)
	defer func() {
		cancel()
		localClient.close()
		pairedClient.close()
		_ = localSrv.Close()
		_ = pairedSrv.Close()
		<-localDone
		<-pairedDone
	}()

	remoteRes := pairedClient.callRPC("br-remote", clefpb.ClefOp_CLEF_OP_BROWSER_ACTION, &clefpb.BrowserActionRequest{
		Action: "navigate",
		Target: "https://example.com",
	})
	if remoteRes.GetOk() ||
		remoteRes.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
		remoteRes.GetError().GetReason() != "ERR_NATIVE_HOST_REQUIRED" {
		t.Fatalf("expected paired browser action rejected with ERR_NATIVE_HOST_REQUIRED, got %+v", remoteRes)
	}

	blockedTargets := []string{
		"http://127.0.0.1:8080",
		"http://localhost:3000",
		"http://[::1]:5173",
		"http://0.0.0.0:8080",
		"http://169.254.169.254/latest/meta-data",
		"file:///etc/passwd",
	}
	for i, target := range blockedTargets {
		res := localClient.callRPC("br-block-"+string(rune('a'+i)), clefpb.ClefOp_CLEF_OP_BROWSER_ACTION, &clefpb.BrowserActionRequest{
			Action: "navigate",
			Target: target,
		})
		if res.GetOk() ||
			res.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
			res.GetError().GetReason() != "BROWSER_TARGET_BLOCKED" {
			t.Fatalf("expected BROWSER_TARGET_BLOCKED for %q, got %+v", target, res)
		}
	}

	allowRes := localClient.callRPC("allow-localhost", clefpb.ClefOp_CLEF_OP_SANDBOX_ALLOW_DOMAIN, &clefpb.AllowDomainRequest{
		Host:  "localhost",
		Scope: clefpb.GrantScope_GRANT_SCOPE_PROJECT,
	})
	if !allowRes.GetOk() {
		t.Fatalf("allow localhost failed: %+v", allowRes.GetError())
	}

	allowedLocalRes := localClient.callRPC("br-localhost-granted", clefpb.ClefOp_CLEF_OP_BROWSER_ACTION, &clefpb.BrowserActionRequest{
		Action: "navigate",
		Target: "http://localhost:3000/app",
	})
	if allowedLocalRes.GetError().GetReason() == "BROWSER_TARGET_BLOCKED" {
		t.Fatalf("expected granted localhost dev server to pass URL guardrail, got %+v", allowedLocalRes.GetError())
	}

	stillBlocked := localClient.callRPC("br-file-still-blocked", clefpb.ClefOp_CLEF_OP_BROWSER_ACTION, &clefpb.BrowserActionRequest{
		Action: "navigate",
		Target: "file:///etc/passwd",
	})
	if stillBlocked.GetError().GetReason() != "BROWSER_TARGET_BLOCKED" {
		t.Fatalf("expected file:// to stay blocked even after localhost grant, got %+v", stillBlocked.GetError())
	}
}
