package clef

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	gh "github.com/SkyMythos-ai/skybot/internal/plugins/github"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	decisionTestPR     = "https://github.com/org/repo/pull/1"
	decisionReviewText = "Correct the spelling of hello in README.md."
	decisionOp         = clefpb.ClefOp_CLEF_OP_MAAS_SET_DECISION_POLICY
)

type decisionReviewProbe struct {
	calls atomic.Int32
}

func (j *decisionReviewProbe) RoundTrip(r *http.Request) (*http.Response, error) {
	defer func() { _ = r.Body.Close() }()
	var body struct {
		State     map[string]string
		Questions map[string]json.RawMessage
		Model     string
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		return nil, err
	}
	if r.Method != http.MethodPost || r.URL.String() != continuityProviderURL+"/v1/systemone" || r.Header.Get("Authorization") != "Bearer "+continuityProviderKey || body.Model != continuityProviderModel {
		return nil, errors.New("unexpected decision request")
	}
	if len(body.State) != 1 || body.State["review"] != decisionReviewText || len(body.Questions) != 1 || body.Questions["review"] == nil {
		return nil, errors.New("unexpected review disclosure")
	}
	j.calls.Add(1)
	const answer = `{"answers":{"review":{"type":"choice","choice":"repair","confidence":0.999,"probabilities":{"repair":0.999,"discussion":0.0005,"uncertain":0.0005}}}}`
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(answer)), Header: http.Header{"Content-Type": {"application/json"}}}, nil
}

type repairFlow struct {
	approvals               *securityApprovalHarness
	env                     *waveTestEnv
	conn                    net.Conn
	dir, child, head, first string
	judge                   *decisionReviewProbe
	checks                  atomic.Int32
}

func decisionTestProvider(t *testing.T, g *Gateway, conn net.Conn) {
	t.Helper()
	g.ApplyHostSecrets(map[string]string{MaasSecretKey(continuityProviderID): continuityProviderKey}, nil)
	in := &clefpb.UpsertMaasProviderRequest{Id: continuityProviderID, Name: "Jev", BaseUrl: continuityProviderURL, ConnectorType: "decision", GatewayKind: "generic", Enabled: true}
	var state clefpb.MaasState
	callGatewayTestRPC(t, conn, "provider", clefpb.ClefOp_CLEF_OP_MAAS_UPSERT_PROVIDER, in, &state)
	if len(state.Providers) != 1 || !state.Providers[0].HasApiKey || state.Providers[0].ApiKeyPreview != "" {
		t.Fatalf("unexpected provider %v", &state)
	}
}

const repairFileProvider = `def antigravity():
    path = os.path.abspath("README.md")
    if open(path).read() != "hellp\n":
        standard_turn()
        return
    assert "SOLIR_SYNTHETIC_SECRET" not in os.environ
    assert "SOLIR_COORDINATOR_TOKEN" not in os.environ
    options = [{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}]
    forbidden = approval("session/request_permission", sessionId="docs",
        toolCall={"toolCallId":"network", "kind":"execute", "rawInput":{"command":"git push origin HEAD"}}, options=options)
    assert forbidden["outcome"].get("optionId") != "yes"
    edit = approval("session/request_permission", sessionId="docs",
        toolCall={"toolCallId":"file", "kind":"edit", "rawInput":{"path":path}}, options=options)
    assert edit["outcome"]["optionId"] == "yes"
    with open(path, "w") as f:
        f.write("hello\n")
    emit(jsonrpc="2.0", method="session/update", params={"sessionId":"docs","update":{
        "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Corrected README.md"}}})

def standard_turn():`

func newRepairFlow(t *testing.T) *repairFlow {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("requires Unix sockets, make and Python")
	}
	env := newWaveTestEnv(t)
	installWorkspaceProviders(t, env)
	program := strings.Replace(runtimeCommandProvider, "def antigravity():", repairFileProvider, 1)
	if err := env.gw.cfg.Tools.SetCustomPath("agy", writeWorktreeProvider(t, "agy", program)); err != nil {
		t.Fatal(err)
	}
	named := createNamedWorkspace(t, env)
	env.mainID = named.Id
	selectTreePermission(t, env, auth.AgentFull)
	runWorkspaceDelegation(t, env, auth.AgentFull, named.WorktreePath, env.project.MainSessionId, env.project.Dir, clefpb.GrantScope_GRANT_SCOPE_ONCE)
	g := env.gw
	f := &repairFlow{env: env, dir: named.WorktreePath, judge: &decisionReviewProbe{}}
	for _, child := range g.orch.ListAllSubagents() {
		if child.ToolId == "agy" {
			f.child, f.first = child.ChildSessionId, child.RunId
		}
	}
	if f.child == "" {
		t.Fatal("missing first assignment")
	}
	f.prepareCommit(t)
	g.ApplyHostSecrets(map[string]string{"SOLIR_SYNTHETIC_SECRET": "synthetic-local-secret"}, nil)
	g.updateSessionBoundPRs(f.child, []string{decisionTestPR})
	g.changeSessionPRs(f.child, func(s *clefpb.Session) bool {
		s.ThreadPullRequests = []*clefpb.ThreadPullRequest{{Url: decisionTestPR, HeadSha: f.head, RunId: f.first, RepairOpen: new(true)}}
		return true
	})
	g.decisions.Client = &http.Client{Transport: f.judge}
	peer, priv := approvalDesktop(t)
	conn, stop := startPeerPipe(t, g, peer)
	t.Cleanup(stop)
	f.conn = conn
	f.approvals = &securityApprovalHarness{conn: conn, pubHex: peer.DevicePubKeyHex, priv: priv, scope: clefpb.GrantScope_GRANT_SCOPE_DENY, done: make(chan struct{})}
	decisionTestProvider(t, g, conn)
	return f
}

func (f *repairFlow) prepareCommit(t *testing.T) {
	t.Helper()
	const fix = "docs-check:\n\t@grep -qx hello README.md\n"
	for name, data := range map[string]string{"Makefile": fix, "README.md": "hellp\n"} {
		if err := os.WriteFile(filepath.Join(f.dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	runGitForTest(t, f.dir, "add", "README.md", "Makefile", "coordinator.txt", "proof.txt")
	runGitForTest(t, f.dir, "commit", "-m", "test: prepare a local pull request")
	runGitForTest(t, f.dir, "remote", "add", "origin", "https://github.com/org/repo.git")
	f.head = projects.ResolveGitHead(t.Context(), f.dir)
	if len(f.head) != 40 {
		t.Fatal("missing git head")
	}
}

func (f *repairFlow) policy(t *testing.T, mode string, grant bool) {
	t.Helper()
	in := decisionTestPolicy(f.env.project.Id, models.PRReview, mode, f.env.gw.maasStatePB().DecisionRevision)
	if grant {
		in.Repair = &clefpb.MaasRepairGrant{SessionId: f.child, Url: decisionTestPR, HeadSha: f.head}
	}
	var state clefpb.MaasState
	callGatewayTestRPC(t, f.conn, "policy-"+mode, decisionOp, in, &state)
	if state.DecisionRevision != in.ExpectedRevision+1 || (len(state.RepairGrants) > 0) != grant {
		t.Fatalf("wrong settings %v", &state)
	}
}

func (f *repairFlow) event() gh.RepairCandidate {
	return gh.RepairCandidate{SessionID: f.child, Ref: gh.PRRef{Host: "github.com", Owner: "org", Repo: "repo", Number: 1, URL: decisionTestPR}, HeadSHA: f.head, EventID: "review-1", Kind: "review", Text: decisionReviewText, Recheck: func(context.Context) error { f.checks.Add(1); return nil }}
}

func (f *repairFlow) offer(t *testing.T, c gh.RepairCandidate) {
	t.Helper()
	if err := f.env.gw.handleRepairCandidate(t.Context(), c); err != nil {
		t.Fatal(err)
	}
	f.env.gw.asyncWG.Wait()
}

func (f *repairFlow) checkFixed(t *testing.T, mode string) {
	t.Helper()
	g := f.env.gw
	child := g.runSnapshot(f.child)
	f.approvals.mu.Lock()
	count := len(f.approvals.requests)
	f.approvals.mu.Unlock()
	if count != 0 || len(g.coordinationSnapshot().Pending) != 0 {
		t.Fatal("file-only repair left an approval or additional work")
	}
	if child.GetRunId() == f.first || child.GetStatus() != sessionlog.RunDone || len(g.orch.ListAllSubagents()) != 2 {
		t.Fatalf("repair did not reuse the writer: %v / %s / %s / %v", child, g.lastSessionOutput(f.child), g.lastSessionOutput(f.env.mainID), g.orch.ListAllSubagents())
	}
	if g.repairGrant(f.env.project.Id) != nil {
		t.Fatal("spent grant was retained")
	}
	for _, thread := range g.orch.ListAllSubagents() {
		if thread.ChildSessionId == f.child && (thread.Permission != mode || thread.ToolId != "agy" || len(thread.RequestRunIds) != 2) {
			t.Fatalf("unexpected repair worker: %v", thread)
		}
	}
	assertCommandProof(t, f.dir, 1)
	assertCommandProof(t, f.env.project.Dir, 0)
	data, err := os.ReadFile(filepath.Join(f.dir, "README.md"))
	if err != nil || string(data) != "hello\n" || projects.ResolveGitHead(t.Context(), f.dir) != f.head {
		t.Fatalf("expected a local uncommitted correction: %q %v", data, err)
	}
}

func TestDecisionRepairReview(t *testing.T) {
	f := newRepairFlow(t)
	g := f.env.gw
	e := f.event()
	f.policy(t, models.Shadow, false)
	f.offer(t, e)
	f.offer(t, e)
	stats := g.maasStatePB().DecisionStats
	if len(stats) != 1 || stats[0].Observations != 1 || stats[0].LastStatus != "would_repair" || f.judge.calls.Load() != 1 {
		t.Fatalf("shadow should only compare once: %v", stats)
	}
	f.policy(t, models.Active, false)
	f.offer(t, e)
	f.policy(t, models.Active, true)
	go f.approvals.readLoop()
	a := g.repairGrant(f.env.project.Id)
	changed := e
	changed.HeadSHA = strings.Repeat("a", 40)
	f.offer(t, changed)
	if f.checks.Load() != 0 || f.judge.calls.Load() != 1 || g.repairSpent(a) {
		t.Fatal("stale or unapproved PR was processed")
	}
	assertCommandProof(t, f.dir, 1)
	f.offer(t, e)
	f.checkFixed(t, auth.AgentFull)
	f.offer(t, e)
	if !g.repairSpent(a) || f.judge.calls.Load() != 2 || f.checks.Load() != 2 {
		t.Fatalf("invalid receipt, provider requests %d, remote checks %d", f.judge.calls.Load(), f.checks.Load())
	}
	assertCommandProof(t, f.dir, 1)
}
