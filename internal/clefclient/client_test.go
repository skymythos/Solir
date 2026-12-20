package clefclient

import (
	"bufio"
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestDialCallAndSyncDelta(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "clfc-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(dir) }()
	sock := filepath.Join(dir, "solird.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()

	const secret = "test-boot-token-123"
	serverErr := make(chan error, 1)
	go func() {
		conn, acceptErr := ln.Accept()
		if acceptErr != nil {
			serverErr <- acceptErr
			return
		}
		defer func() { _ = conn.Close() }()
		rd := bufio.NewReader(conn)
		line, rErr := rd.ReadString('\n')
		if rErr != nil || strings.TrimSpace(line) != secret {
			serverErr <- rErr
			return
		}
		kind, payload, dErr := bus.DecodeFrame(rd)
		if dErr != nil || kind != bus.FrameKindRPCReq {
			serverErr <- dErr
			return
		}
		var req clefpb.RpcRequest
		if uErr := proto.Unmarshal(payload, &req); uErr != nil {
			serverErr <- uErr
			return
		}
		bootBytes, _ := proto.Marshal(&clefpb.BootstrapResponse{DaemonEpoch: 7})
		resBytes, _ := proto.Marshal(&clefpb.RpcResponse{ReqId: req.GetReqId(), Ok: true, Payload: bootBytes})
		if eErr := bus.EncodeFrame(conn, bus.FrameKindRPCRes, resBytes); eErr != nil {
			serverErr <- eErr
			return
		}
		deltaBytes, _ := proto.Marshal(&clefpb.SyncDelta{SessionId: "sess-1", Seq: 3})
		if eErr := bus.EncodeFrame(conn, bus.FrameKindSyncDelta, deltaBytes); eErr != nil {
			serverErr <- eErr
			return
		}
		serverErr <- nil
	}()

	deltaCh := make(chan *clefpb.SyncDelta, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	client, err := Dial(ctx, sock, secret, Handlers{
		OnSyncDelta: func(d *clefpb.SyncDelta) {
			deltaCh <- d
		},
	})
	if err != nil {
		t.Fatalf("Dial failed: %v", err)
	}
	defer func() { _ = client.Close() }()

	var resp clefpb.BootstrapResponse
	if err := client.Call(ctx, clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{}, &resp); err != nil {
		t.Fatalf("Call failed: %v", err)
	}
	if resp.GetDaemonEpoch() != 7 {
		t.Fatalf("epoch = %d, want 7", resp.GetDaemonEpoch())
	}

	select {
	case d := <-deltaCh:
		if d.GetSessionId() != "sess-1" || d.GetSeq() != 3 {
			t.Fatalf("unexpected delta: %+v", d)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for SyncDelta")
	}

	if err := <-serverErr; err != nil {
		t.Fatalf("server error: %v", err)
	}
}
