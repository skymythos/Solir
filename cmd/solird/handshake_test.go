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
	home := t.TempDir()
	t.Setenv("SOLIR_HOME", home)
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

	for _, name := range []string{"state.json", "meta/auth.json"} {
		if _, err := os.Stat(filepath.Join(home, name)); !os.IsNotExist(err) {
			t.Fatalf("unexpected CLI or bearer state %q: %v", name, err)
		}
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
