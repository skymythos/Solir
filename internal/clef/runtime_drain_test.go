package clef

import (
	"context"
	"errors"
	"sync"
	"testing"
	"testing/synctest"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func TestRuntimeDrainRejectsBusyState(t *testing.T) {
	g := &Gateway{ledger: orchestration.NewLedger()}
	g.admissions.Store("session", "reservation")
	if g.TryDrainRuntime() {
		t.Fatal("drained a reserved admission")
	}
	g.admissions.Delete("session")
	g.ledger.ActiveWaves["wave"] = &orchestration.Wave{}
	if g.TryDrainRuntime() {
		t.Fatal("drained an active wave")
	}
	delete(g.ledger.ActiveWaves, "wave")
	g.sessionActivity = map[string]sessionActivity{"local": {runID: "run", status: runFinishing}}
	if g.TryDrainRuntime() {
		t.Fatal("drained before the last run committed")
	}
	g.sessionActivity["local"] = sessionActivity{status: sessionlog.RunRunning}
	if g.TryDrainRuntime() {
		t.Fatal("drained an indirect run")
	}
	g.sessionActivity["local"] = sessionActivity{status: sessionlog.RunDone}
	g.approvalWaiters.Register("pending")
	if g.TryDrainRuntime() {
		t.Fatal("drained before approval resolution")
	}
	g.approvalWaiters.Remove("pending")
	g.sshPeers.RegisterPTY("terminal", "remote")
	if g.TryDrainRuntime() {
		t.Fatal("drained an attached terminal")
	}
	g.sshPeers.DeletePTY("terminal")
	if !g.TryDrainRuntime() {
		t.Fatal("idle runtime refused to drain")
	}
	if !g.TryDrainRuntime() {
		t.Fatal("idle runtime did not stay sealed")
	}
}

func TestRuntimeDrainPreservesLocalTerminal(t *testing.T) {
	closed := make(chan struct{})
	g := &Gateway{pty: sandbox.NewPTYManager(sandbox.PTYManagerConfig{
		UserHome: t.TempDir(), OnExit: func(string, sandbox.PtyProfile) { close(closed) },
	})}
	defer func() { _ = g.pty.Close() }()
	terminal, err := g.pty.Spawn(t.Context(), sandbox.PtySpawnInput{Profile: sandbox.PtyProfileHostShell, Shell: "/bin/sh"})
	if err != nil {
		t.Fatal(err)
	}
	if g.TryDrainRuntime() {
		t.Fatal("drained a running local terminal")
	}
	if err := g.pty.Write(terminal.SessionID, []byte("exit\n")); err != nil {
		t.Fatal(err)
	}
	<-closed
	if !g.TryDrainRuntime() {
		t.Fatal("terminal exit did not release the runtime")
	}
}

func TestRuntimeDrainPendingRPC(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const op = clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP
		g := &Gateway{
			scrubber: NewSecretScrubber(),
			handlers: make(map[clefpb.ClefOp]opHandler),
		}
		entered := make(chan struct{})
		drain := make(chan bool)
		finish := make(chan struct{})
		g.handlers[op] = func(context.Context, *peerConn, *clefpb.RpcRequest) (proto.Message, error) {
			close(entered)
			if <-drain {
				return nil, errors.New("drained during an RPC")
			}
			g.asyncWG.Go(func() { <-finish })
			return &clefpb.BootstrapResponse{}, nil
		}
		peer := dialPipePeer(t, g, PeerContext{Transport: "unix-socket"})
		go func() {
			<-entered
			drain <- g.TryDrainRuntime()
		}()
		if res := callPipeRPC(t, peer, "before", op, nil); !res.GetOk() {
			t.Fatalf("busy probe interrupted accepted work: %v", res.GetError())
		}
		synctest.Wait()
		if g.TryDrainRuntime() {
			t.Fatal("drained while a background task was running")
		}
		close(finish)
		g.asyncWG.Wait()
		if !g.TryDrainRuntime() {
			t.Fatal("completed work held the gate")
		}
		res := callPipeRPC(t, peer, "after", op, nil)
		if res.GetOk() || res.GetError().GetReason() != "RUNTIME_DRAINING" {
			t.Fatal("sealed runtime admitted a new RPC")
		}
	})
}

func TestRuntimeDrainRacesAdmission(t *testing.T) {
	for range 32 {
		g := &Gateway{}
		start := make(chan struct{})
		var wg sync.WaitGroup
		var entered bool
		wg.Go(func() {
			<-start
			entered = g.asyncWG.Begin()
		})
		close(start)
		sealed := g.TryDrainRuntime()
		wg.Wait()
		if entered == sealed {
			t.Fatal("drain and admission did not serialize")
		}
		if entered {
			g.asyncWG.End()
		}
		if !g.TryDrainRuntime() {
			t.Fatal("gate remained busy after work completed")
		}
	}
}

func TestRuntimeDrainBlocksIndirectAdmission(t *testing.T) {
	g := &Gateway{}
	if !g.TryDrainRuntime() {
		t.Fatal("idle runtime did not seal")
	}
	if _, err := g.reserveRun(t.Context(), "new", &clefpb.SendPromptRequest{}); !errors.Is(err, errRuntimeDraining) {
		t.Fatalf("new run: %v", err)
	}
	if _, _, err := g.RequestApproval(t.Context(), nil, &clefpb.ApprovalRequest{}); !errors.Is(err, errRuntimeDraining) {
		t.Fatalf("new approval: %v", err)
	}
	if _, err := g.handleIMInboundEvent(t.Context(), plugins.IMInboundEvent{}); !errors.Is(err, errRuntimeDraining) {
		t.Fatalf("new IM work: %v", err)
	}
	g.asyncWG.Go(func() { t.Error("scheduled work after runtime drain") })
	g.asyncWG.Wait()
}
