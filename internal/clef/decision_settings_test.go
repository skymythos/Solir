package clef

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/maas/decision"
)

func decisionTestPolicy(project, scenario, mode string, rev uint32) *clefpb.SetMaasDecisionPolicyRequest {
	route := &clefpb.MaasDecisionRoute{Scenario: scenario, Mode: mode}
	if mode != models.Off {
		route.Model, route.ProviderId = continuityProviderModel, continuityProviderID
	}
	return &clefpb.SetMaasDecisionPolicyRequest{ExpectedRevision: rev, Policy: &clefpb.MaasDecisionPolicy{ProjectId: project, Routes: []*clefpb.MaasDecisionRoute{route}}}
}

func decisionTestSave(t *testing.T, conn net.Conn, id string, in *clefpb.SetMaasDecisionPolicyRequest) *clefpb.MaasState {
	t.Helper()
	var result clefpb.MaasState
	callGatewayTestRPC(t, conn, id, decisionOp, in, &result)
	if !in.ReadOnly && result.DecisionRevision != in.ExpectedRevision+1 {
		t.Fatal("revision not advanced")
	}
	return &result
}

func TestDecisionScopesAndProviderRevocation(t *testing.T) {
	env := newWaveTestEnv(t)
	g, c, project := env.gw, env.clientPipe, env.project.Id
	decisionTestProvider(t, g, c)
	global := decisionTestPolicy("", models.ThreadRouting, models.Shadow, 0)
	decisionTestSave(t, c, "global", global)
	original := g.decisionFor(project, models.ThreadRouting)
	if original.Mode != models.Shadow || original.Scope != project {
		t.Fatal("global policy not inherited")
	}
	override := decisionTestPolicy(project, models.ThreadRouting, models.Off, 1)
	decisionTestSave(t, c, "override", override)
	callGatewayTestRPCExpectErr(t, c, "stale", decisionOp, override)
	if g.decisionFor(project, models.ThreadRouting).Mode != "" || g.decisionCurrent(original) {
		t.Fatal("stale or disabled rule is active")
	}
	next := decisionTestPolicy(project, models.ContextRanking, models.Active, 2)
	decisionTestSave(t, c, "context", next)
	if g.decisionFor(project, models.ThreadRouting).Mode != models.Shadow || g.decisionFor(project, models.ContextRanking).Mode != models.Active {
		t.Fatal("inheritance lost when a project rule is removed")
	}
	var removed clefpb.MaasState
	callGatewayTestRPC(t, c, "delete", clefpb.ClefOp_CLEF_OP_MAAS_DELETE_PROVIDER, &clefpb.DeleteMaasProviderRequest{ProviderId: continuityProviderID}, &removed)
	if removed.DecisionRevision != 4 || len(removed.DecisionPolicies) != 2 || len(removed.Providers) != 0 {
		t.Fatalf("provider removal did not retire rules: %v", &removed)
	}
	for _, rule := range removed.DecisionPolicies {
		if r := rule.Routes[0]; r.Mode != models.Off || r.ProviderId != "" || r.Model != "" {
			t.Fatal("credential removal left a live rule")
		}
	}
	raw, err := os.ReadFile(g.stateMetaPath())
	if err != nil || bytes.Contains(raw, []byte(continuityProviderKey)) {
		t.Fatal("unsafe or missing persisted state")
	}
	decisionTestProvider(t, g, c)
	if g.decisionFor(project, models.ThreadRouting).Mode != "" {
		t.Fatal("recreating a provider silently reactivated an old rule")
	}
}

func TestDecisionPolicyAtomicFailure(t *testing.T) {
	env := newWaveTestEnv(t)
	g, c := env.gw, env.clientPipe
	decisionTestProvider(t, g, c)
	in := decisionTestPolicy("", models.ThreadRouting, models.Shadow, 0)
	decisionTestSave(t, c, "first", in)
	path := g.stateMetaPath()
	if err := os.Rename(path, path+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	callGatewayTestRPCExpectErr(t, c, "failed-write", decisionOp, decisionTestPolicy("", models.ThreadRouting, models.Active, 1))
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".saved", path); err != nil {
		t.Fatal(err)
	}
	state := decisionTestSave(t, c, "refresh", &clefpb.SetMaasDecisionPolicyRequest{ReadOnly: true})
	if state.DecisionRevision != 1 || g.decisionFor(env.project.Id, models.ThreadRouting).Mode != models.Shadow {
		t.Fatal("a failed save became effective")
	}
}

func TestDecisionRPCRejectsInvalidRoutesAndCLIBindings(t *testing.T) {
	env := newWaveTestEnv(t)
	g, c := env.gw, env.clientPipe
	in := decisionTestPolicy("", models.ThreadRouting, models.Active, 0)
	callGatewayTestRPCExpectErr(t, c, "missing", decisionOp, in)
	decisionTestProvider(t, g, c)
	for name, mutate := range map[string]func(*clefpb.SetMaasDecisionPolicyRequest){
		"read-write":       func(p *clefpb.SetMaasDecisionPolicyRequest) { p.ReadOnly = true },
		"invalid-mode":     func(p *clefpb.SetMaasDecisionPolicyRequest) { p.Policy.Routes[0].Mode = "full" },
		"invalid-scenario": func(p *clefpb.SetMaasDecisionPolicyRequest) { p.Policy.Routes[0].Scenario = "approval" },
		"cross-provider":   func(p *clefpb.SetMaasDecisionPolicyRequest) { p.Policy.Routes[0].Model = "gemini-decision-2" },
		"repeat": func(p *clefpb.SetMaasDecisionPolicyRequest) {
			p.Policy.Routes = append(p.Policy.Routes, p.Policy.Routes[0])
		},
		"global-grant":    func(p *clefpb.SetMaasDecisionPolicyRequest) { p.Repair = &clefpb.MaasRepairGrant{} },
		"missing-project": func(p *clefpb.SetMaasDecisionPolicyRequest) { p.Policy.ProjectId = "no-such-project" },
	} {
		invalid := proto.CloneOf(in)
		mutate(invalid)
		callGatewayTestRPCExpectErr(t, c, name, decisionOp, invalid)
	}
	callGatewayTestRPCExpectErr(t, c, "discovery", clefpb.ClefOp_CLEF_OP_MAAS_SYNC_PROVIDER, &clefpb.SyncMaasProviderRequest{ProviderId: continuityProviderID})
	callGatewayTestRPCExpectErr(t, c, "route", clefpb.ClefOp_CLEF_OP_MAAS_SET_CLI_ROUTING, &clefpb.SetMaasCliRoutingRequest{Cli: "codex", Mode: "maas", ProviderId: continuityProviderID})
	callGatewayTestRPCExpectErr(t, c, "assignment", clefpb.ClefOp_CLEF_OP_MAAS_UPDATE_ASSIGNMENTS, &clefpb.UpdateMaasAssignmentsRequest{ProviderId: continuityProviderID})
	callGatewayTestRPCExpectErr(t, c, "change", clefpb.ClefOp_CLEF_OP_MAAS_UPSERT_PROVIDER, &clefpb.UpsertMaasProviderRequest{Id: continuityProviderID, BaseUrl: "https://example.com", Enabled: true})
	g.stateMu.Lock()
	g.maasRouting["codex"] = maas.CLIRoutingConfig{ProviderID: continuityProviderID, Mode: "maas"}
	g.stateMu.Unlock()
	if g.buildMaasBindingSpec(t.TempDir(), "codex", continuityProviderModel).APIKey != "" {
		t.Fatal("decision key reached a chat binding")
	}
	g.ApplyHostSecrets(nil, []string{MaasSecretKey(continuityProviderID)})
	callGatewayTestRPCExpectErr(t, c, "no-key", decisionOp, in)
	if g.maasStatePB().DecisionRevision != 0 {
		t.Fatal("invalid configurations changed permissions")
	}
}

type decisionTransport func(*http.Request) (*http.Response, error)

func (rt decisionTransport) RoundTrip(r *http.Request) (*http.Response, error) { return rt(r) }

func TestDecisionAbstentionAndKeyRotation(t *testing.T) {
	env := newWaveTestEnv(t)
	g, c := env.gw, env.clientPipe
	decisionTestProvider(t, g, c)
	decisionTestSave(t, c, "configure", decisionTestPolicy("", models.Complexity, models.Active, 0))
	r := g.decisionFor(env.project.Id, models.Complexity)
	input := models.ComplexityHint("Check documentation")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if ev, result := g.decisions.ClassifyHint(ctx, r, input); result != "" || !ev.Failed {
		t.Fatal("canceled input reached provider")
	}
	probe := func(req *http.Request) (*http.Response, error) {
		defer func() { _ = req.Body.Close() }()
		const low = `{"answers":{"hint":{"type":"choice","confidence":0.7,"choice":"complex","probabilities":{"standard":0.2,"complex":0.7,"uncertain":0.1}}}}`
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(low))}, nil
	}
	g.decisions.Client = &http.Client{Transport: decisionTransport(probe)}
	if _, got := g.decisions.ClassifyHint(t.Context(), r, input); got != "" {
		t.Fatal("weak advice was applied")
	}
	g.decisions.Client = &http.Client{Transport: decisionTransport(func(req *http.Request) (*http.Response, error) {
		g.secrets.Apply(map[string]string{MaasSecretKey(continuityProviderID): "second-key"}, nil)
		return probe(req)
	})}
	ev, result := g.decisions.ClassifyHint(t.Context(), r, input)
	if ev.Status != models.StatusStale || !ev.Failed || result != "" || g.decisionCurrent(r) {
		t.Fatalf("accepted result after key rotation: %v", ev.Status)
	}
	g.ApplyHostSecrets(map[string]string{MaasSecretKey(continuityProviderID): continuityProviderKey}, nil)
	if g.decisionCurrent(r) {
		t.Fatal("an obsolete credential lease became current again")
	}
	ev, result = g.decisions.ClassifyHint(t.Context(), r, input)
	if ev.Status != models.StatusStale || result != "" {
		t.Fatal("rotated credential reused for old request")
	}
}

func TestDecisionThresholdsAndRedaction(t *testing.T) {
	env := newWaveTestEnv(t)
	for _, scenario := range []string{models.ThreadRouting, models.PRReview, models.ContextRanking, models.Complexity} {
		r := models.Request{Scenario: scenario}
		for _, a := range []decision.Answer{
			{Choice: "t1", Confidence: 0.5, Probabilities: map[string]float64{"t1": 1}},
			{Choice: "t1", Confidence: 0.999, Probabilities: map[string]float64{"t1": 0.55, "t2": 0.45}},
		} {
			if r.Choice(a) != "" {
				t.Fatal("unexpected false confidence")
			}
		}
	}
	text := env.gw.decisionText("Fix for alice@example.org at /Users/test/checkout/README.md token: copiedSecret URL https://example.com", models.MessageLimit)
	for _, raw := range []string{"alice", "copiedSecret", "example", "checkout"} {
		if strings.Contains(text, raw) {
			t.Fatal("leaked sensitive decision text")
		}
	}
}
