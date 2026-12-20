package main

import (
	"bufio"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestSolirdUnixSocketHandshakeAndExitWithParent(t *testing.T) {
	t.Setenv("SKYBOT_HOME", t.TempDir())
	sockDir, err := os.MkdirTemp("/tmp", "slrd-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(sockDir) }()
	sockPath := filepath.Join(sockDir, "s.sock")

	stdinR, stdinW := io.Pipe()
	stdoutR, stdoutW := io.Pipe()

	doneCh := make(chan error, 1)
	go func() {
		doneCh <- runDaemon(sockPath, true, stdinR, stdoutW)
	}()

	const secret = "boot-secret-256bit-test"
	_, _ = stdinW.Write([]byte(`{"bootSecret":"` + secret + `","hostName":"TestHost","secrets":{"OPENAI_API_KEY":"sk-boot-secret-12345"}}` + "\n"))

	line, err := bufio.NewReader(stdoutR).ReadString('\n')
	if err != nil {
		t.Fatalf("read ready banner: %v", err)
	}
	var banner readyBanner
	if err := json.Unmarshal([]byte(line), &banner); err != nil || !banner.Ready || banner.Socket != sockPath {
		t.Fatalf("unexpected ready banner: %q err=%v", line, err)
	}

	_, _ = stdinW.Write([]byte(`{"op":"secrets.sync","set":{"ANTHROPIC_API_KEY":"sk-live-sync-99999"},"delete":["OPENAI_API_KEY"]}` + "\n"))
	_, _ = stdinW.Write([]byte(`{"op":"system.wake"}` + "\n"))

	// Verify unauthorized connection without bootSecret is immediately dropped
	badConn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatalf("dial unix: %v", err)
	}
	_, _ = badConn.Write([]byte("wrong-secret\n"))
	_ = badConn.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	buf := make([]byte, 8)
	if n, err := badConn.Read(buf); err == nil && n > 0 {
		t.Fatalf("expected bad secret connection to close")
	}
	_ = badConn.Close()

	// Verify authorized connection succeeds with Protobuf bootstrap
	goodConn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatalf("dial unix good: %v", err)
	}
	defer func() { _ = goodConn.Close() }()
	_, _ = goodConn.Write([]byte(secret + "\n"))
	reqBytes, _ := proto.Marshal(&clefpb.RpcRequest{ReqId: "hs-1", Op: clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP})
	if err := bus.EncodeFrame(goodConn, bus.FrameKindRPCReq, reqBytes); err != nil {
		t.Fatalf("EncodeFrame: %v", err)
	}
	kind, body, err := bus.DecodeFrame(goodConn)
	if err != nil || kind != bus.FrameKindRPCRes {
		t.Fatalf("expected RPCRes, got kind=%v err=%v", kind, err)
	}
	var res clefpb.RpcResponse
	if err := proto.Unmarshal(body, &res); err != nil || !res.GetOk() {
		t.Fatalf("bootstrap over UDS failed: %+v", &res)
	}

	// ExitWithParent: closing stdin must terminate solird and remove the socket within 1s
	_ = stdinW.Close()
	select {
	case err := <-doneCh:
		if err != nil {
			t.Fatalf("daemon exited with error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("solird failed to exit when parent closed stdin")
	}
	if _, err := os.Stat(sockPath); !os.IsNotExist(err) {
		t.Fatalf("expected unix socket to be cleaned up on exit")
	}
}

func TestSolirdResidentModeSurvivesStdinEOFAndHonorsShutdownOp(t *testing.T) {
	t.Setenv("SOLIR_HOME", t.TempDir())
	sockDir, err := os.MkdirTemp("/tmp", "slrd-res-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(sockDir) }()
	sockPath := filepath.Join(sockDir, "s.sock")

	stdinR, stdinW := io.Pipe()
	stdoutR, stdoutW := io.Pipe()

	doneCh := make(chan error, 1)
	go func() {
		doneCh <- runDaemonWithOptions(sockPath, true, true, stdinR, stdoutW)
	}()

	const secret = "resident-boot-secret-test"
	_, _ = stdinW.Write([]byte(`{"bootSecret":"` + secret + `","hostName":"ResidentHost"}` + "\n"))

	line, err := bufio.NewReader(stdoutR).ReadString('\n')
	if err != nil {
		t.Fatalf("read ready banner: %v", err)
	}
	var banner readyBanner
	if err := json.Unmarshal([]byte(line), &banner); err != nil || !banner.Ready {
		t.Fatalf("unexpected ready banner: %q err=%v", line, err)
	}

	_, _ = stdinW.Write([]byte(`{"op":"p2p.status","p2pStatus":{"nodeId":"iroh-node-abc","mode":"direct-lan"}}` + "\n"))

	tokenPath := filepath.Join(sockDir, "solird.token")
	rawTok, err := os.ReadFile(tokenPath)
	if err != nil || string(rawTok) != secret+"\n" {
		t.Fatalf("expected token file with boot secret, got %q err=%v", string(rawTok), err)
	}

	conn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatalf("dial unix: %v", err)
	}
	defer func() { _ = conn.Close() }()
	_, _ = conn.Write([]byte(secret + "\n"))
	reqBytes, _ := proto.Marshal(&clefpb.RpcRequest{ReqId: "res-1", Op: clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP})
	if err := bus.EncodeFrame(conn, bus.FrameKindRPCReq, reqBytes); err != nil {
		t.Fatalf("EncodeFrame: %v", err)
	}
	kind, body, err := bus.DecodeFrame(conn)
	if err != nil || kind != bus.FrameKindRPCRes {
		t.Fatalf("expected RPCRes, got kind=%v err=%v", kind, err)
	}
	var res clefpb.RpcResponse
	if err := proto.Unmarshal(body, &res); err != nil || !res.GetOk() {
		t.Fatalf("bootstrap over UDS failed: %+v", &res)
	}
	var boot clefpb.BootstrapResponse
	if err := proto.Unmarshal(res.GetPayload(), &boot); err != nil {
		t.Fatalf("unmarshal bootstrap: %v", err)
	}
	if boot.GetP2P().GetNodeId() != "iroh-node-abc" {
		t.Fatalf("expected p2p node id iroh-node-abc, got %q", boot.GetP2P().GetNodeId())
	}

	_, _ = stdinW.Write([]byte(`{"op":"daemon.shutdown"}` + "\n"))
	_ = stdinW.Close()

	select {
	case err := <-doneCh:
		if err != nil {
			t.Fatalf("daemon exited with error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("resident solird failed to exit on daemon.shutdown")
	}
}
