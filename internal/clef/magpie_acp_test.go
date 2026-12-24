package clef

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const magpieCheckModel = "solircheck/echo"

func TestMagpieACP(t *testing.T) {
	id := os.Getenv("SOLIR_TEST_MAGPIE_AGENT")
	if id == "" {
		t.Skip("run node scripts/verify-magpie-acp.mjs")
	}
	port, err := strconv.ParseUint(os.Getenv("SOLIR_TEST_MAGPIE_PORT"), 10, 16)
	if err != nil || port < 1024 {
		t.Fatal("expected a private Magpie port")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, ".local", "share"))
	t.Setenv("LOCALAPPDATA", filepath.Join(home, "AppData", "Local"))
	bin := tools.ExplicitEnvToolPath(id, home)
	if !filepath.IsAbs(bin) {
		t.Fatal("expected an explicit installation")
	}
	env := newTestGatewayEnv(t, t.TempDir(), home)
	g := env.gw
	if err := g.cfg.Tools.SetCustomPath(id, bin); err != nil {
		t.Fatal(err)
	}
	configureMagpieCheck(t, env, id, fmt.Sprintf("http://127.0.0.1:%d/v1", port))
	session, err := g.createSessionInternal(t.Context(), &clefpb.CreateSessionRequest{ToolId: id})
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("SOLIR_TEST_MAGPIE_QUESTIONS") == "1" {
		runMagpieTurn(t, g, session, "ASK")
		return
	}
	previous := runMagpieTurn(t, g, session, "ALPHA")
	current := runMagpieTurn(t, g, session, "BETA")
	if current != previous {
		t.Fatalf("%s lost the native session between turns", id)
	}
}

func runMagpieTurn(t *testing.T, g *Gateway, session *clefpb.Session, marker string) string {
	t.Helper()
	id := session.ToolId
	req := &clefpb.SendPromptRequest{
		SessionId: session.Id, ToolId: id, Model: "auto", WorkspaceMode: "discuss",
		Prompt: "Reply with the brief acknowledgement for SOLIR_REQUEST_" + marker + ". Do not use any tools.",
	}
	start := time.Now()
	if marker == "ASK" {
		req.Prompt = "For SOLIR_REQUEST_ASK ask me to pick colors and acknowledge my choices."
	}
	sendMagpiePrompt(t, g, req, marker)
	g.asyncWG.Wait()
	run := g.runSnapshot(session.Id)
	answer := strings.TrimSpace(g.lastSessionOutput(session.Id))
	if run.GetStatus() != "done" || answer != "SOLIR_OK_"+marker {
		t.Fatalf("%s %s status=%s expected a complete marker", id, marker, run.GetStatus())
	}
	caps := g.sessionSnapshot(session.Id).GetAgentCapabilities()
	if caps == nil || caps.GetCurrentModel() == "" {
		t.Fatal("session did not publish its model")
	}
	if caps.GetPersistentThreads() != clefpb.CapabilityMode_CAPABILITY_MODE_NATIVE {
		t.Fatal("the installed client did not negotiate native session recovery")
	}
	ref := g.cfg.Sessions.History(session.Id).Successful.Native
	if ref == nil || ref.ThreadID == "" || ref.TurnID != run.GetRunId() {
		t.Fatal("missing completed native session reference")
	}
	t.Logf("%s %s model=%s native=true done after %s", id, marker, caps.GetCurrentModel(), time.Since(start).Round(time.Millisecond))
	g.adapters.DropSession(session.Id)
	if g.sessionSnapshot(session.Id).GetAgentCapabilities() != nil {
		t.Fatal("retained capabilities after detaching")
	}
	return ref.ThreadID
}

func sendMagpiePrompt(t *testing.T, g *Gateway, req *clefpb.SendPromptRequest, marker string) {
	t.Helper()
	conn, stop := startPeerPipe(t, g, recoveryPeer().peer)
	defer stop()
	if err := conn.SetDeadline(time.Now().Add(30 * time.Second)); err != nil {
		t.Fatal(err)
	}
	res := callKeyedRPC(t, conn, "send", "check-"+marker, clefpb.ClefOp_CLEF_OP_SESSION_SEND, req)
	var receipt clefpb.SendPromptResponse
	if !res.GetOk() || proto.Unmarshal(res.Payload, &receipt) != nil || receipt.RunId == "" {
		t.Fatal("missing send receipt")
	}
	expectQuestion := marker == "ASK"
	for {
		kind, data, err := bus.DecodeFrame(conn)
		if err != nil {
			t.Fatal(err)
		}
		if kind == bus.FrameKindSyncDelta && magpieCompleted(t, data, req.SessionId, receipt.RunId) {
			if expectQuestion {
				t.Fatal("missing question")
			}
			return
		}
		if kind != bus.FrameKindRPCReq {
			continue
		}
		if !expectQuestion {
			t.Fatal("unexpected client request")
		}
		reply := magpieQuestionReply(t, data, req.SessionId, receipt.RunId)
		if err := bus.EncodeFrame(conn, bus.FrameKindRPCRes, reply); err != nil {
			t.Fatal(err)
		}
		expectQuestion = false
	}
}

func magpieCompleted(t *testing.T, data []byte, sessionID, runID string) bool {
	t.Helper()
	var delta clefpb.SyncDelta
	if err := proto.Unmarshal(data, &delta); err != nil {
		t.Fatal(err)
	}
	if delta.Op != clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED {
		return false
	}
	var event clefpb.TurnEvent
	if proto.Unmarshal(delta.Payload, &event) != nil || event.SessionId != sessionID || event.RunId != runID || event.Status != "done" {
		t.Fatal("unexpected turn completion")
	}
	return true
}

func magpieQuestionReply(t *testing.T, payload []byte, sessionID, runID string) []byte {
	t.Helper()
	var rpc clefpb.RpcRequest
	if proto.Unmarshal(payload, &rpc) != nil || rpc.Op != clefpb.ClefOp_CLEF_OP_USER_INPUT_REQUEST {
		t.Fatalf("unexpected client request %s", rpc.Op)
	}
	var request clefpb.UserInputRequest
	if proto.Unmarshal(rpc.Payload, &request) != nil || request.SessionId != sessionID || request.RunId != runID || request.RequestId == "" {
		t.Fatal("unexpected question identity")
	}
	if len(request.Questions) != 1 {
		t.Fatal("expected one question")
	}
	q := request.Questions[0]
	if q.Id == "" || !q.MultiSelect || len(q.Options) != 3 || q.Options[0].Label != "Blue" || q.Options[1].Label != "Green" || q.Options[2].Label != "Gold" {
		t.Fatal("missing multiple-choice options")
	}
	reply, err := proto.Marshal(&clefpb.UserInputReply{
		RequestId: request.RequestId,
		Answers:   map[string]*clefpb.UserInputAnswer{q.Id: {Answers: []string{"Blue", "Gold"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := proto.Marshal(&clefpb.RpcResponse{ReqId: rpc.ReqId, Ok: true, Payload: reply})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func configureMagpieCheck(t *testing.T, env *testGatewayEnv, id, endpoint string) {
	t.Helper()
	layout, err := env.policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(layout.Root, env.userHome+string(filepath.Separator)) {
		t.Fatal("test profile escaped the scratch home")
	}
	if id != "grok" {
		if err := os.Link(os.Getenv("SOLIR_TEST_NODE"), filepath.Join(layout.BinDir(), "node")); err != nil {
			t.Fatal(err)
		}
	}
	home := layout.ProfileHome("default")
	switch id {
	case "qwen":
		writeMagpieConfig(t, home, ".qwen/settings.json", fmt.Sprintf(`{
"security":{"auth":{"selectedType":"openai"}},
"model":{"name":%q},
"modelProviders":{"openai":[{"id":%q,"baseUrl":%q,"envKey":"OPENAI_API_KEY"}]},
"env":{"OPENAI_API_KEY":"magpie"},
"ui":{"enableFollowupSuggestions":false,"enableSpeculation":false},
"memory":{"enableManagedAutoMemory":false,"enableManagedAutoDream":false},
"general":{"enableAutoUpdate":false},
"privacy":{"usageStatisticsEnabled":false},
"telemetry":{"enabled":false}
}`, magpieCheckModel, magpieCheckModel, endpoint))
	case "grok":
		writeMagpieConfig(t, home, ".grok/config.toml", fmt.Sprintf(`[models]
default = "solircheck"
[model.solircheck]
model = %q
base_url = %q
api_backend = "chat_completions"
api_key = "magpie"
[features]
turn_summary = false
title_refresh = false
[ui]
prompt_suggestions = false
`, magpieCheckModel, endpoint))
	case "dsh":
		g := env.gw
		g.ApplyHostSecrets(map[string]string{MaasSecretKey("check"): "magpie"}, nil)
		g.stateMu.Lock()
		defer g.stateMu.Unlock()
		g.maasRouting[id] = maas.CLIRoutingConfig{Mode: "maas", ProviderID: "check", DefaultModel: magpieCheckModel}
		g.maasProviders["check"] = &maas.MaasProvider{
			ID: "check", Enabled: true, RootURL: endpoint, V1URL: endpoint,
			Models: []maas.MaasModel{{ID: magpieCheckModel}}, CLIAssignments: map[string][]string{id: {magpieCheckModel}},
		}
	default:
		t.Fatal("unsupported provider")
	}
}

func writeMagpieConfig(t *testing.T, home, name, config string) {
	t.Helper()
	dest := filepath.Join(home, name)
	if err := os.MkdirAll(filepath.Dir(dest), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dest, []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
}
