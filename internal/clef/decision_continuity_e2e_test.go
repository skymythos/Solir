package clef

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/maas"
)

const (
	continuityProviderID    = "decision-typesafe-continuity"
	continuityProviderURL   = "https://api.typesafe.ai"
	continuityProviderModel = "jev-latest"
	continuityProviderKey   = "fixture-only-continuity-key"
)

type continuityJudge struct {
	mu       sync.Mutex
	requests []string
}

func (j *continuityJudge) RoundTrip(req *http.Request) (*http.Response, error) {
	defer func() { _ = req.Body.Close() }()
	var body json.RawMessage
	if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
		return nil, err
	}
	j.mu.Lock()
	j.requests = append(j.requests, string(body))
	j.mu.Unlock()
	if req.Method != http.MethodPost || req.URL.String() != continuityProviderURL+"/v1/systemone" || req.Header.Get("Authorization") != "Bearer "+continuityProviderKey {
		return nil, errors.New("incorrect Jev endpoint or credentials")
	}
	var batch struct {
		Model     string
		Questions map[string]struct{ Criteria map[string]string }
	}
	if err := json.Unmarshal(body, &batch); err != nil {
		return nil, err
	}
	if batch.Model != continuityProviderModel || len(batch.Questions) != 2 || len(batch.Questions["target"].Criteria) != 2 || batch.Questions["target"].Criteria["none"] == "" {
		return nil, errors.New("expected one opaque candidate and an abstention")
	}
	answers := make(map[string]any)
	for name, choice := range map[string]string{"target": "t1", "intent": "continue"} {
		criteria := batch.Questions[name].Criteria
		if len(criteria) < 2 || criteria[choice] == "" {
			return nil, errors.New("missing routing criteria")
		}
		probabilities := make(map[string]float64, len(criteria))
		for label := range criteria {
			probabilities[label] = 0.001 / float64(len(criteria)-1)
		}
		probabilities[choice] = 0.999
		answers[name] = map[string]any{"type": "choice", "choice": choice, "confidence": 0.999, "probabilities": probabilities}
	}
	data, err := json.Marshal(map[string]any{"answers": answers})
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(data))}, nil
}

func (j *continuityJudge) attach(g *Gateway) {
	g.secrets.Apply(map[string]string{MaasSecretKey(continuityProviderID): continuityProviderKey}, nil)
	g.decisions.Client = &http.Client{Transport: j}
}

func (j *continuityJudge) checkPayloads(t *testing.T, f *coordinationRestart, worker *clefpb.SubagentActivity, steps ...string) {
	t.Helper()
	j.mu.Lock()
	defer j.mu.Unlock()
	if len(j.requests) != len(steps) {
		t.Fatalf("expected %d decision requests, got %d", len(steps), len(j.requests))
	}
	forbidden := []string{continuityProviderKey, f.project, f.parent, f.home, f.user, worker.ChildSessionId, worker.RunId,
		"Use Harbour edition", "Target autumn release", "other-project-only", "guides/checklist.md", "Worker finished", "Run documentation check", treeCommand}
	forbidden = append(forbidden, worker.RequestRunIds...)
	for i, step := range steps {
		body := j.requests[i]
		if !strings.Contains(body, "Coordinator request "+step) || !strings.Contains(body, "Docs") || !strings.Contains(body, `"t1"`) {
			t.Fatalf("round %s omitted the request or opaque worker title", step)
		}
		for _, private := range forbidden {
			if strings.Contains(body, private) {
				t.Fatalf("round %s disclosed private project or execution data", step)
			}
		}
	}
}

func continuityRoute(t *testing.T, f *coordinationRestart, mode string) *clefpb.MaasState {
	t.Helper()
	peer, _ := approvalDesktop(t)
	conn, closePipe := startPeerPipe(t, f.g, peer)
	defer closePipe()
	op := clefpb.ClefOp_CLEF_OP_MAAS_SET_DECISION_POLICY
	var current clefpb.MaasState
	callGatewayTestRPC(t, conn, "observe", op, &clefpb.SetMaasDecisionPolicyRequest{ReadOnly: true}, &current)
	if mode == "" {
		return &current
	}
	route := &clefpb.MaasDecisionRoute{Scenario: "routing", Mode: mode, ProviderId: continuityProviderID, Model: continuityProviderModel}
	policy := &clefpb.MaasDecisionPolicy{ProjectId: f.project, Routes: []*clefpb.MaasDecisionRoute{route}}
	var saved clefpb.MaasState
	callGatewayTestRPC(t, conn, "configure-"+mode, op, &clefpb.SetMaasDecisionPolicyRequest{ExpectedRevision: current.DecisionRevision, Policy: policy}, &saved)
	if saved.DecisionRevision != current.DecisionRevision+1 {
		t.Fatal("decision policy was not committed")
	}
	return &saved
}

func checkShadowObservation(t *testing.T, f *coordinationRestart) {
	t.Helper()
	state := continuityRoute(t, f, "")
	for _, stat := range state.DecisionStats {
		if stat.ProjectId != f.project || stat.Scenario != "routing" || stat.Mode != "shadow" {
			continue
		}
		if stat.Observations != 1 || stat.Compared != 1 || stat.Matches != 1 || stat.Abstained != 0 || stat.Failed != 0 {
			t.Fatalf("unexpected shadow comparison: %v", stat)
		}
		return
	}
	t.Fatal("missing shadow observation")
}

func checkContinuitySelection(t *testing.T, f *coordinationRestart, child *clefpb.SubagentActivity) {
	t.Helper()
	events, err := f.g.cfg.Sessions.Replay(f.parent, 0)
	if err != nil {
		t.Fatal(err)
	}
	var selections []string
	links := 0
	for _, event := range events {
		block := envelopeToStreamBlock(event, "claude")
		if block.GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT {
			continue
		}
		if strings.HasPrefix(block.Content, "Assigned ") {
			selections = append(selections, block.Content)
		}
		if block.GetMeta().GetTurnId() == child.RequestRunIds[2] && strings.Contains(block.Content, "solir://thread/"+child.ChildSessionId) {
			links++
		}
	}
	if links != 1 || !slices.Equal(selections, []string{"Assigned one", "Assigned two"}) {
		t.Fatalf("expected two coordinator selections and one direct link, got %v and %d", selections, links)
	}
}

func TestDecisionContinuityShadowThenActive(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires Unix sockets, make and Python")
	}
	f := restartFixture(t)
	g := f.g
	coordinator := strings.Replace(continuityCoordinator, "    assign(step, system)", `    assert step != "three", "coordinator selection after direct routing"
    assign(step, system)`, 1)
	worker := strings.Replace(continuityWorker, "Run documentation check (one|two|three)", "(?:Run documentation check |Coordinator request )(one|two|three)", 1)
	for tool, source := range map[string]string{"claude": coordinator, "agy": worker} {
		if err := g.cfg.Tools.SetCustomPath(tool, writeWorktreeProvider(t, tool, source)); err != nil {
			t.Fatal(err)
		}
	}
	dir := requireProjectSnapshot(t, g, f.project).Dir
	if err := os.WriteFile(filepath.Join(dir, "Makefile"), []byte("docs-check:\n\t@echo checked >> proof.txt\n"), 0600); err != nil {
		t.Fatal(err)
	}
	revision := continuityMemory(t, f, "")
	judge := &continuityJudge{}
	judge.attach(g)
	g.stateMu.Lock()
	g.maasProviders[continuityProviderID] = &maas.MaasProvider{ID: continuityProviderID, Name: "Jev", ConnectorType: models.DecisionConnector, BaseURL: continuityProviderURL, RootURL: continuityProviderURL, V1URL: continuityProviderURL + "/v1", Enabled: true, Models: []maas.MaasModel{{ID: continuityProviderModel}}}
	g.stateMu.Unlock()
	first := assignContinuityWorker(t, f, "one", auth.AgentFull, 1)
	judge.checkPayloads(t, f, first)
	continuityRoute(t, f, "shadow")
	second := assignContinuityWorker(t, f, "two", auth.AgentFull, 2)
	judge.checkPayloads(t, f, second, "two")
	checkShadowObservation(t, f)
	if second.ChildSessionId != first.ChildSessionId || second.Prompt != "Run documentation check two" || second.RunId == first.RunId {
		t.Fatalf("shadow changed normal dispatch: %v", second)
	}
	saved := continuityRoute(t, f, "active")
	g = f.restart(t)
	judge.attach(g)
	continuityMemory(t, f, revision)
	if current := continuityRoute(t, f, ""); current.DecisionRevision != saved.DecisionRevision {
		t.Fatal("lost decision settings on restart")
	}
	third := assignContinuityWorker(t, f, "three", auth.AgentAuto, 3)
	judge.checkPayloads(t, f, third, "two", "three")
	if third.ChildSessionId != first.ChildSessionId || third.Prompt != "Coordinator request three" || third.RunId == second.RunId || !slices.Equal(third.RequestRunIds[:2], second.RequestRunIds) {
		t.Fatalf("active routing changed thread identity, original prompt or run origins: %v", third)
	}
	checkContinuitySelection(t, f, third)
}
