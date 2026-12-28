package clef

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func TestNativePredictionAdmission(t *testing.T) {
	g := &Gateway{adapters: adapters.NewRouter(nil)}
	t.Cleanup(func() {
		if err := g.adapters.Close(); err != nil {
			t.Error(err)
		}
	})
	peer := recoveryPeer()
	ctx := context.WithValue(t.Context(), agentRunKey{}, agentRun{peer: peer})
	for _, c := range []struct {
		tool, version string
		want          adapters.PredictionMode
	}{
		{"claude", "2.1.351", adapters.PredictionNative},
		{"claude", "", adapters.PredictionOff},
		{"claude", "2.1.12", adapters.PredictionOff},
		{"codex", "", adapters.PredictionOff},
		{"codex", "0.163.0", adapters.PredictionOff},
		{"codex", "0.164.0-alpha.10", adapters.PredictionOff},
		{"codex", "0.164.0-alpha.11", adapters.PredictionNative},
		{"codex", "0.164.0", adapters.PredictionNative},
		{"codex", "0.167.0-alpha.0", adapters.PredictionNative},
		{"codex", "0.167.0-alpha.1", adapters.PredictionInterruptible},
		{"codex", "0.180.0-alpha.5.1", adapters.PredictionInterruptible},
		{"gemini", "1.0.0", adapters.PredictionOff},
	} {
		in := &clefpb.SendPromptRequest{ToolId: c.tool, WorkspaceMode: "read", AllowPrediction: true}
		entry := tools.ToolEntry{ID: c.tool, Version: c.version, Installed: true}
		catalog := g.buildBootstrapCLIs([]tools.ToolEntry{entry})
		for _, cli := range catalog {
			if cli.Id == c.tool && (cli.Capabilities.PromptPrediction == clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE) != (c.want != adapters.PredictionOff) {
				t.Fatalf("catalog disagrees for %+v", c)
			}
		}
		if g.predictionForTurn(ctx, in, entry) != c.want {
			t.Fatalf("native support for %+v", c)
		}
		if g.predictionForTurn(t.Context(), in, entry) != adapters.PredictionOff {
			t.Fatal("missing caller allowed")
		}
		goal := context.WithValue(ctx, goalTurnKey{}, goalTurn{instruction: "do something"})
		if g.predictionForTurn(goal, in, entry) != adapters.PredictionOff {
			t.Fatal("automatic turn allowed")
		}
		in.CollaborationMode = "plan"
		if g.predictionForTurn(ctx, in, entry) != adapters.PredictionOff {
			t.Fatal("plan allowed")
		}
		in.CollaborationMode = ""
		in.AllowPrediction = false
		if g.predictionForTurn(ctx, in, entry) != adapters.PredictionOff {
			t.Fatal("disabled flag ignored")
		}
	}
}

func predictionFixture(t *testing.T, predict adapters.PromptPrediction) (*Gateway, *clefpb.SendPromptRequest, *clefpb.SessionPredictionRequest) {
	t.Helper()
	g, sid := relayThread(t)
	in := &clefpb.SendPromptRequest{SessionId: sid, ToolId: "claude", WorkspaceMode: "discuss", AllowPrediction: true}
	const run = "source"
	if _, err := g.reserveRun(t.Context(), run, in); err != nil {
		t.Fatal(err)
	}
	if err := g.markDispatch(sid, run); err != nil {
		t.Fatal(err)
	}
	g.offerPrediction(in, run, predict)
	req := &clefpb.SessionPredictionRequest{SessionId: sid, RunId: run, ExpectedEpoch: requireSessionSnapshot(t, g, sid).Epoch}
	if g.currentPrediction(req) != nil {
		t.Fatal("visible during execution")
	}
	if err := g.finishLocalRun(in, run, nil, nil, 1); err != nil {
		t.Fatal(err)
	}
	return g, in, req
}

func predictionRequest(t *testing.T, in *clefpb.SessionPredictionRequest) *clefpb.RpcRequest {
	t.Helper()
	payload, err := proto.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	return &clefpb.RpcRequest{Op: clefpb.ClefOp_CLEF_OP_SESSION_PREDICTION, Payload: payload}
}

func readPrediction(t *testing.T, g *Gateway, req *clefpb.RpcRequest) string {
	t.Helper()
	out, err := g.opSessionPrediction(t.Context(), recoveryPeer(), req)
	if err != nil {
		t.Error(err)
		return ""
	}
	return out.(*clefpb.SessionPredictionResponse).Text
}

func TestSessionPredictionReadOnce(t *testing.T) {
	var calls atomic.Int32
	g, _, in := predictionFixture(t, func(context.Context) (string, error) { calls.Add(1); return "Check my changes", nil })
	req := predictionRequest(t, in)
	if _, err := g.opSessionPrediction(t.Context(), &peerConn{}, req); err == nil {
		t.Fatal("untrusted read")
	}
	wrong := proto.CloneOf(in)
	wrong.ExpectedEpoch++
	if readPrediction(t, g, predictionRequest(t, wrong)) != "" || calls.Load() != 0 {
		t.Fatal("wrong epoch")
	}
	wrong.Cancel = true
	if readPrediction(t, g, predictionRequest(t, wrong)) != "" || g.currentPrediction(in) == nil {
		t.Fatal("a stale cancel revoked the active prediction")
	}
	before := requireSessionSnapshot(t, g, in.SessionId)
	out := make(chan string, 3)
	for range 3 {
		go func() { out <- readPrediction(t, g, req) }()
	}
	for range 3 {
		if got := <-out; got != "Check my changes" {
			t.Errorf("got %q", got)
		}
	}
	if calls.Load() != 1 || !proto.Equal(before, requireSessionSnapshot(t, g, in.SessionId)) {
		t.Fatal("sample repeated or mutated history")
	}
	if p := g.currentPrediction(in); p == nil || p.predict != nil || p.cancel != nil {
		t.Fatal("finished sample retained its request")
	}
	g.dropRuntimeSession(in.SessionId)
	if readPrediction(t, g, req) != "" {
		t.Fatal("cached suggestion after revocation")
	}
}

func TestSessionPredictionCancellation(t *testing.T) {
	for _, action := range []string{"next", "disable", "drop"} {
		t.Run(action, func(t *testing.T) {
			started := make(chan struct{})
			g, s, in := predictionFixture(t, func(ctx context.Context) (string, error) {
				close(started)
				<-ctx.Done()
				return "stale", nil
			})
			req := predictionRequest(t, in)
			done := make(chan string, 1)
			go func() { done <- readPrediction(t, g, req) }()
			select {
			case <-started:
			case <-done:
				t.Fatal("suggestion did not start")
			}
			switch action {
			case "next":
				if _, err := g.reserveRun(t.Context(), "next", s); err != nil {
					t.Fatal(err)
				}
				if err := g.finishLocalRun(s, "next", context.Canceled, nil, 0); !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
			case "disable":
				in.Cancel = true
				if readPrediction(t, g, predictionRequest(t, in)) != "" {
					t.Fatal("cancel produced text")
				}
			case "drop":
				g.dropRuntimeSession(s.SessionId)
			}
			if text := <-done; text != "" || readPrediction(t, g, req) != "" {
				t.Fatal("stale reply")
			}
		})
	}
}

type predictionAdapter struct {
	*stubCodexStreamAdapter
	asked       atomic.Bool
	reads       atomic.Int32
	coordinator atomic.Bool
}

func (a *predictionAdapter) RunTurn(_ context.Context, req adapters.TurnRequest, _ adapters.EventSink) (adapters.TurnResult, error) {
	a.asked.Store(req.Prediction != adapters.PredictionOff)
	a.coordinator.Store(req.ReadOnly && req.Thread == nil)
	return adapters.TurnResult{Text: "Completed", Predict: func(context.Context) (string, error) {
		a.reads.Add(1)
		return "Check the sidebar.", nil
	}}, nil
}

func newPredictionGateway(t *testing.T) (*Gateway, *predictionAdapter) {
	t.Helper()
	g := openStageATestGateway(t, t.TempDir(), t.TempDir())
	t.Cleanup(func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	})
	bin := setupCodexBinaryAndAuth(t, g, true)
	if entry := g.resolveToolEntry("codex"); entry.BinaryPath != bin || entry.Version != stubCodexVersion {
		t.Fatalf("prediction fixture needs its own Codex %s, matched=%t version=%q", stubCodexVersion, entry.BinaryPath == bin, entry.Version)
	}
	stub := &predictionAdapter{stubCodexStreamAdapter: newStubCodexStreamAdapter()}
	installTestAdapter(t, g, stub)
	return g, stub
}

func TestSessionPredictionProjectCoordinator(t *testing.T) {
	g, stub := newPredictionGateway(t)
	repo := t.TempDir()
	initGatewayGitRepo(t, repo)
	out, err := invokeDirectOp(t, g, clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{Dir: repo, Name: "Atlas", CoordinatorTool: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	project := out.(*clefpb.Project)
	child, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ProjectId: project.Id, ToolId: "codex", ParentSessionId: project.MainSessionId})
	if err != nil {
		t.Fatal(err)
	}
	in := &clefpb.SendPromptRequest{SessionId: project.MainSessionId, ToolId: "codex", Model: "auto", Prompt: "Discuss the sidebar.", WorkspaceMode: "coordinate", AllowPrediction: true}
	receipt, err := g.sendSessionPrompt(t.Context(), recoveryPeer(), in, "project-ask")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	s := requireSessionSnapshot(t, g, in.SessionId)
	if !stub.asked.Load() || !stub.coordinator.Load() || s.LatestRun.GetStatus() != "done" {
		t.Fatalf("coordinator scope mismatch: native=%t, transient=%t, status=%q, output=%q", stub.asked.Load(), stub.coordinator.Load(), s.LatestRun.GetStatus(), g.lastSessionOutput(s.Id))
	}
	action := &clefpb.SessionPredictionRequest{SessionId: child.Id, RunId: receipt.RunId, ExpectedEpoch: child.Epoch}
	if readPrediction(t, g, predictionRequest(t, action)) != "" || stub.reads.Load() != 0 {
		t.Fatal("coordinator suggestion leaked into a sibling")
	}
	action.SessionId, action.ExpectedEpoch = s.Id, s.Epoch
	if readPrediction(t, g, predictionRequest(t, action)) != "Check the sidebar." || stub.reads.Load() != 1 {
		t.Fatal("missing coordinator suggestion")
	}
}

func TestSessionPredictionThroughGateway(t *testing.T) {
	g, stub := newPredictionGateway(t)
	s, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: "codex", Title: "Layout"})
	if err != nil {
		t.Fatal(err)
	}
	in := &clefpb.SendPromptRequest{SessionId: s.Id, ToolId: s.ToolId, Model: "auto", Prompt: "Inspect the sidebar.", WorkspaceMode: "discuss", AllowPrediction: true}
	receipt, err := g.sendSessionPrompt(t.Context(), recoveryPeer(), in, "ask")
	if err != nil {
		t.Fatal(err)
	}
	g.asyncWG.Wait()
	s = requireSessionSnapshot(t, g, s.Id)
	if !stub.asked.Load() || s.LatestRun.GetStatus() != "done" || stub.reads.Load() != 0 {
		t.Fatalf("native request %t, status %s, reads %d, version %s, output %s", stub.asked.Load(), s.LatestRun.GetStatus(), stub.reads.Load(), g.resolveToolEntry("codex").Version, g.lastSessionOutput(s.Id))
	}
	conn, stop := startPeerPipe(t, g, recoveryPeer().peer)
	defer stop()
	action := &clefpb.SessionPredictionRequest{SessionId: s.Id, RunId: receipt.RunId, ExpectedEpoch: s.Epoch}
	response := callPipeRPC(t, conn, "predict", clefpb.ClefOp_CLEF_OP_SESSION_PREDICTION, action)
	var out clefpb.SessionPredictionResponse
	if !response.Ok || proto.Unmarshal(response.Payload, &out) != nil || out.Text != "Check the sidebar." || out.ExpiresAtUnixMs <= time.Now().UnixMilli() || stub.reads.Load() != 1 {
		t.Fatalf("prediction %q error %v, reads %d", out.Text, response.GetError(), stub.reads.Load())
	}
	if s.LastSeq != requireSessionSnapshot(t, g, s.Id).LastSeq || g.lastSessionOutput(s.Id) != "Completed" {
		t.Fatal("prediction mutated the thread")
	}
}

func TestSessionPredictionExpiry(t *testing.T) {
	var calls atomic.Int32
	g, _, in := predictionFixture(t, func(context.Context) (string, error) {
		calls.Add(1)
		return "Expired", nil
	})
	g.runStateMu.Lock()
	p := g.sessionActivity[in.SessionId].prediction
	p.expires = time.Now().Add(-time.Millisecond)
	g.runStateMu.Unlock()
	if readPrediction(t, g, predictionRequest(t, in)) != "" || calls.Load() != 0 {
		t.Fatal("expired prediction requested")
	}
	g.stopPredictions()
	if p.timer.Stop() || g.sessionActivity[in.SessionId].prediction != nil {
		t.Fatal("shutdown retained a prediction timer")
	}
}

func TestSessionPredictionAccountBoundary(t *testing.T) {
	for _, target := range []string{"session", "global"} {
		t.Run(target, func(t *testing.T) {
			g, _, in := predictionFixture(t, func(context.Context) (string, error) { return "Before switch", nil })
			profile, err := g.cfg.Policy.UpsertProfile(sandbox.ProfileMeta{ID: "work", Name: "Work"})
			if err != nil {
				t.Fatal(err)
			}
			change := &clefpb.SandboxProfileSetActiveRequest{ProfileId: profile.ID}
			if target == "session" {
				change.SessionId = in.SessionId
			}
			payload, err := proto.Marshal(change)
			if err != nil {
				t.Fatal(err)
			}
			req := predictionRequest(t, in)
			if readPrediction(t, g, req) != "Before switch" {
				t.Fatal("suggestion not offered")
			}
			if _, err = g.opSandboxProfileSetActive(t.Context(), recoveryPeer(), &clefpb.RpcRequest{Payload: payload}); err != nil {
				t.Fatal(err)
			}
			if readPrediction(t, g, req) != "" || g.sessionActivity[in.SessionId].prediction != nil {
				t.Fatal("retained old identity")
			}
		})
	}
}
