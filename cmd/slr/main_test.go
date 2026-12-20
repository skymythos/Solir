package main

import (
	"bytes"
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	"github.com/SkyMythos-ai/skybot/internal/clef"
	pb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/daemon"
)

func TestNoDemoStateWithoutDaemon(t *testing.T) {
	home := filepath.Join(t.TempDir(), "solir")
	t.Setenv("SOLIR_HOME", home)
	var out bytes.Buffer
	for _, arg := range []string{"version", "help", "tui"} {
		if err := run([]string{arg}, strings.NewReader("version\nquit\n"), &out); err != nil {
			t.Fatal(err)
		}
	}
	if !strings.Contains(out.String(), home) || !strings.Contains(out.String(), daemon.Version) {
		t.Fatalf("unexpected output: %s", out.String())
	}
	if err := run([]string{"sessions"}, nil, &out); err == nil {
		t.Fatal("expected a missing daemon error")
	}
	if _, err := os.Stat(home); !os.IsNotExist(err) {
		t.Fatalf("CLI initialized local state: %v", err)
	}
}

func TestCLIUsesDaemonAgentAndSessionState(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", t.TempDir())
	rt, err := daemon.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	server, conn := net.Pipe()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer func() { _ = server.Close() }()
		_ = rt.ServeStream(ctx, server, clef.PeerContext{Transport: "unix-socket"})
	}()
	t.Cleanup(func() {
		cancel()
		_ = conn.Close()
		<-done
		if err := rt.Close(); err != nil {
			t.Error(err)
		}
	})
	var out bytes.Buffer
	c := client{conn: conn, out: &out}
	if err := c.dispatch("agent", []string{"create", "Architect", "Design", "systems"}); err != nil {
		t.Fatal(err)
	}
	var profile pb.AgentProfile
	if err := protojson.Unmarshal(out.Bytes(), &profile); err != nil {
		t.Fatal(err)
	}
	if profile.GetId() == "" || profile.GetRole() != "Design systems" {
		t.Fatalf("unexpected profile %v", &profile)
	}
	out.Reset()
	if err := c.dispatch("agent", []string{"export", profile.GetId()}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "Architect") {
		t.Fatalf("missing profile: %s", &out)
	}
	sessionID, err := c.targetSessionID("", &pb.CreateSessionRequest{AgentProfileId: profile.GetId(), ToolId: "codex", Model: "model-1", Effort: "high"})
	if err != nil {
		t.Fatal(err)
	}
	boot, err := c.bootstrap()
	if err != nil {
		t.Fatal(err)
	}
	if len(boot.GetSessions()) != 1 || boot.GetSessions()[0].GetId() != sessionID {
		t.Fatalf("created session not found: %v", boot.GetSessions())
	}
	saved := boot.GetSessions()[0]
	if saved.GetAgentProfileId() != profile.GetId() || saved.GetToolId() != "codex" || saved.GetModel() != "model-1" || saved.GetEffort() != "high" {
		t.Fatalf("wrong session: %v", saved)
	}
	out.Reset()
	if err := c.dispatch("sessions", nil); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), sessionID) {
		t.Fatal("missing session")
	}
	if _, err := os.Stat(filepath.Join(home, "state.json")); !os.IsNotExist(err) {
		t.Fatalf("unexpected demo state: %v", err)
	}
}

func TestSubmitUsesClefWithoutRunningAgent(t *testing.T) {
	for _, target := range []string{"-tool", "-session"} {
		t.Run(target, func(t *testing.T) { testPromptSubmission(t, target) })
	}
}

func testPromptSubmission(t *testing.T, target string) {
	t.Helper()
	args := []string{"-session", "sess-a", "review", "project"}
	ops := []pb.ClefOp{pb.ClefOp_CLEF_OP_SESSION_SEND}
	if target == "-tool" {
		args = []string{"-tool", "codex", "review", "project"}
		ops = append([]pb.ClefOp{pb.ClefOp_CLEF_OP_SESSION_CREATE}, ops...)
	}
	server, conn := net.Pipe()
	defer func() { _ = conn.Close() }()
	var out bytes.Buffer
	c := client{conn: conn, out: &out}
	done := make(chan error, 1)
	go func() {
		defer func() { _ = server.Close() }()
		done <- servePromptFixture(server, ops)
	}()
	if err := c.submit(args); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if out.String() != "session=sess-a run=run-a\n" {
		t.Fatalf("incorrect receipt: %q", out.String())
	}
}

func servePromptFixture(server net.Conn, ops []pb.ClefOp) error {
	for _, op := range ops {
		kind, data, err := bus.DecodeFrame(server)
		if err != nil {
			return err
		}
		req := &pb.RpcRequest{}
		if err := proto.Unmarshal(data, req); err != nil {
			return err
		}
		if kind != bus.FrameKindRPCReq || req.GetOp() != op {
			return fmt.Errorf("expected RPC %s", op)
		}
		var result proto.Message = &pb.Session{Id: "sess-a", ToolId: "codex"}
		if op == pb.ClefOp_CLEF_OP_SESSION_SEND {
			var prompt pb.SendPromptRequest
			if err := proto.Unmarshal(req.GetPayload(), &prompt); err != nil {
				return err
			}
			if prompt.GetSessionId() != "sess-a" || prompt.GetToolId() != "" || prompt.GetPrompt() != "review project" {
				return fmt.Errorf("unexpected prompt: %v", &prompt)
			}
			result = &pb.SendPromptResponse{RunId: "run-a"}
		}
		body, err := proto.Marshal(result)
		if err != nil {
			return err
		}
		reply, err := proto.Marshal(&pb.RpcResponse{ReqId: req.GetReqId(), Ok: true, Payload: body})
		if err != nil {
			return err
		}
		if err := bus.EncodeFrame(server, bus.FrameKindRPCRes, reply); err != nil {
			return err
		}
	}
	return nil
}
