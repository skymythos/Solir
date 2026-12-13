package clef

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const buggyLedgerPy = `def merge_intervals(intervals):
    if not intervals:
        return []
    merged = [list(intervals[0])]
    for start, end in intervals[1:]:
        if start < merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [tuple(pair) for pair in merged]


def clamp_budget(amount, low, high):
    if amount < low:
        return low
    if amount > high:
        return high
    return amount
`

const ledgerUnitTestPy = `import unittest
from ledger import merge_intervals, clamp_budget


class LedgerTests(unittest.TestCase):
    def test_merge_unsorted_overlapping(self):
        self.assertEqual(merge_intervals([(5, 8), (1, 4), (2, 6)]), [(1, 8)])

    def test_merge_touching_boundaries(self):
        self.assertEqual(merge_intervals([(1, 3), (3, 5), (7, 9)]), [(1, 5), (7, 9)])

    def test_clamp_valid(self):
        self.assertEqual(clamp_budget(150, 0, 100), 100)
        self.assertEqual(clamp_budget(-10, 0, 100), 0)
        self.assertEqual(clamp_budget(42, 0, 100), 42)

    def test_clamp_invalid_bounds_raises(self):
        with self.assertRaises(ValueError):
            clamp_budget(50, 100, 10)


if __name__ == "__main__":
    unittest.main()
`

type liveTaskMetrics struct {
	mu           sync.Mutex
	textChunks   int
	thinkingHits int
	toolCalls    int
	diffBlocks   int
	planBlocks   int
	approvals    int
	lastEvent    *clefpb.TurnEvent
	toolNames    []string
}

func (m *liveTaskMetrics) recordDelta(delta *clefpb.SyncDelta) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch delta.GetOp() {
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA:
		m.textChunks++
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED:
		m.recordBlock(delta.GetPayload())
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_PLAN_UPDATED:
		m.planBlocks++
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED:
		var tev clefpb.TurnEvent
		if proto.Unmarshal(delta.GetPayload(), &tev) == nil {
			m.lastEvent = &tev
			return true
		}
	}
	return false
}

func (m *liveTaskMetrics) recordBlock(raw []byte) {
	var blk clefpb.StreamBlock
	if proto.Unmarshal(raw, &blk) != nil {
		return
	}
	switch blk.GetKind() {
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_THINKING:
		m.thinkingHits++
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL:
		m.toolCalls++
		m.toolNames = append(m.toolNames, blk.GetTitle()+":"+strings.TrimSpace(blk.GetContent()))
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF:
		m.diffBlocks++
	case clefpb.StreamBlockKind_STREAM_BLOCK_KIND_NOTICE:
		if blk.GetTitle() == "Plan" {
			m.planBlocks++
		}
	}
}

func initLiveTestGitRepo(t *testing.T) string {
	t.Helper()
	repoDir := filepath.Join(t.TempDir(), "ledger-repo")
	if err := os.MkdirAll(repoDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "ledger.py"), []byte(buggyLedgerPy), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "test_ledger.py"), []byte(ledgerUnitTestPy), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "solir-test@example.com"},
		{"config", "user.name", "Solir Test"},
		{"add", "ledger.py", "test_ledger.py"},
		{"commit", "-m", "initial buggy ledger"},
	} {
		cmd := exec.Command("/usr/bin/git", args...)
		cmd.Dir = repoDir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
		}
	}
	return repoDir
}

func runPythonTests(dir string) (string, error) {
	cmd := exec.Command("/usr/bin/python3", "-m", "unittest", "-v")
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func openRealCodexGateway(t *testing.T, solirHome, userHome string) *Gateway {
	t.Helper()
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	sessStore, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := policy.SetDiscovery(true, true); err != nil {
		t.Fatal(err)
	}
	toolMgr, err := tools.OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	projMgr := projects.NewManager(solirHome, userHome, nil)
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Auth:      authMgr,
		Trust:     trust,
		Bus:       bus.NewEventBus(256),
		Sessions:  sessStore,
		Policy:    policy,
		Tools:     toolMgr,
		Projects:  projMgr,
		Driver:    sandbox.NewDefaultDriver(),
	})
	if err != nil {
		t.Fatal(err)
	}
	return gw
}

func waitRealCodexTurn(
	t *testing.T,
	conn net.Conn,
	pubHex string,
	priv ed25519.PrivateKey,
	timeout time.Duration,
) *liveTaskMetrics {
	t.Helper()
	metrics := &liveTaskMetrics{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			kind, body, err := bus.DecodeFrame(conn)
			if err != nil {
				return
			}
			if kind == bus.FrameKindRPCReq {
				metrics.mu.Lock()
				metrics.approvals++
				metrics.mu.Unlock()
				respondCodexTestApproval(conn, body, pubHex, priv)
				continue
			}
			if kind != bus.FrameKindSyncDelta {
				continue
			}
			var delta clefpb.SyncDelta
			if proto.Unmarshal(body, &delta) == nil && metrics.recordDelta(&delta) {
				return
			}
		}
	}()
	select {
	case <-done:
		return metrics
	case <-time.After(timeout):
		t.Fatalf("timed out after %s waiting for real codex turn completion", timeout)
		return metrics
	}
}

func TestCodexRealCodingTaskThroughGatewayWorktreeAndMerge(t *testing.T) {
	if os.Getenv("SOLIR_LIVE_CODEX_E2E") != "1" {
		t.Skip("set SOLIR_LIVE_CODEX_E2E=1 to run live real-task Codex Gateway test")
	}
	userHome, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(userHome, ".codex", "auth.json")); err != nil {
		t.Skip("host ~/.codex/auth.json not present")
	}

	repoDir := initLiveTestGitRepo(t)
	if out, err := runPythonTests(repoDir); err == nil {
		t.Fatalf("expected initial tests to fail before codex fixes bugs, got:\n%s", out)
	}

	solirHome := t.TempDir()
	gw := openRealCodexGateway(t, solirHome, userHome)
	defer func() {
		if closeErr := gw.Close(); closeErr != nil {
			t.Errorf("close gateway: %v", closeErr)
		}
	}()

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubHex := hex.EncodeToString(pub)
	clientConn, cleanup := startPeerPipe(t, gw, PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Real Task Mac"},
		DevicePubKeyHex: pubHex,
		Transport:       "unix-socket",
	})
	defer cleanup()

	importRes := callTestRPC(t, clientConn, "r-import-auth", clefpb.ClefOp_CLEF_OP_SANDBOX_IMPORT_AUTH, &clefpb.ImportAuthRequest{
		ToolId:    "codex",
		ProfileId: "default",
	})
	if !importRes.GetOk() {
		t.Fatalf("import codex auth failed: %v", importRes.GetError())
	}

	toolsRes := callTestRPC(t, clientConn, "r-tools", clefpb.ClefOp_CLEF_OP_TOOLS_LIST, nil)
	var toolList clefpb.ListToolsResponse
	if err := proto.Unmarshal(toolsRes.GetPayload(), &toolList); err != nil {
		t.Fatal(err)
	}
	var codexBin string
	for _, entry := range toolList.GetTools() {
		if entry.GetId() == "codex" && entry.GetInstalled() {
			codexBin = entry.GetBinaryPath()
		}
	}
	if codexBin == "" {
		t.Fatalf("expected opt-in discovery to auto-detect local codex binary")
	}
	t.Logf("[discovery] auto-detected local codex: %s", codexBin)

	projRes := callTestRPC(t, clientConn, "r-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name:            "Ledger Real Task",
		Dir:             repoDir,
		CoordinatorTool: "codex",
	})
	if !projRes.GetOk() {
		t.Fatalf("create project failed: %v", projRes.GetError())
	}
	var proj clefpb.Project
	if err := proto.Unmarshal(projRes.GetPayload(), &proj); err != nil {
		t.Fatal(err)
	}

	sessRes := callTestRPC(t, clientConn, "r-sess", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		ProjectId:   proj.GetId(),
		Title:       "Fix Ledger Bugs",
		ToolId:      "codex",
		UseWorktree: true,
	})
	if !sessRes.GetOk() {
		t.Fatalf("create worktree session failed: %v", sessRes.GetError())
	}
	var sess clefpb.Session
	if err := proto.Unmarshal(sessRes.GetPayload(), &sess); err != nil {
		t.Fatal(err)
	}
	t.Logf("[worktree] branch=%s path=%s", sess.GetBranch(), sess.GetWorktreePath())

	send1 := callTestRPC(t, clientConn, "r-send-1", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ProjectId: proj.GetId(),
		ToolId:    "codex",
		Prompt:    "Inspect ledger.py and test_ledger.py in the current directory, run `/usr/bin/python3 -m unittest -v` to observe the failures, fix the bugs in ledger.py, re-run `/usr/bin/python3 -m unittest -v` to confirm all tests pass, and reply with a brief summary.",
	})
	if !send1.GetOk() {
		t.Fatalf("turn 1 send failed: %v", send1.GetError())
	}
	m1 := waitRealCodexTurn(t, clientConn, pubHex, priv, 90*time.Second)
	if m1.lastEvent == nil || m1.lastEvent.GetError() != "" {
		t.Fatalf("turn 1 failed: event=%+v output=%q", m1.lastEvent, gw.sessionLastOutputText(sess.GetId()))
	}
	t.Logf("[turn 1] chunks=%d thinking=%d tools=%d diffs=%d plans=%d approvals=%d usage=%+v",
		m1.textChunks, m1.thinkingHits, m1.toolCalls, m1.diffBlocks, m1.planBlocks, m1.approvals, m1.lastEvent.GetUsage())
	summary1 := gw.sessionLastOutputText(sess.GetId())
	t.Logf("[turn 1 summary]\n%s", summary1)
	if !strings.Contains(summary1, " ") {
		t.Fatalf("expected spaced prose in streamed codex output, got %q", summary1)
	}

	wtOut, wtErr := runPythonTests(sess.GetWorktreePath())
	if wtErr != nil {
		t.Fatalf("expected worktree tests to PASS after codex fix, err=%v\n%s", wtErr, wtOut)
	}
	if _, mainErr := runPythonTests(repoDir); mainErr == nil {
		t.Fatal("expected main repo to remain untouched before merge (worktree isolation)")
	}

	send2 := callTestRPC(t, clientConn, "r-send-2", clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId: sess.GetId(),
		ProjectId: proj.GetId(),
		ToolId:    "codex",
		Prompt:    "Add a new test method `test_empty_intervals` to test_ledger.py verifying `merge_intervals([]) == []`, run `/usr/bin/python3 -m unittest -v`, and reply DONE.",
	})
	if !send2.GetOk() {
		t.Fatalf("turn 2 send failed: %v", send2.GetError())
	}
	m2 := waitRealCodexTurn(t, clientConn, pubHex, priv, 90*time.Second)
	if m2.lastEvent == nil || m2.lastEvent.GetError() != "" {
		t.Fatalf("turn 2 failed: event=%+v", m2.lastEvent)
	}
	t.Logf("[turn 2] chunks=%d tools=%d diffs=%d approvals=%d reply=%q",
		m2.textChunks, m2.toolCalls, m2.diffBlocks, m2.approvals, gw.sessionLastOutputText(sess.GetId()))

	wtOut2, wtErr2 := runPythonTests(sess.GetWorktreePath())
	if wtErr2 != nil || !strings.Contains(wtOut2, "test_empty_intervals") {
		t.Fatalf("expected turn 2 worktree tests with test_empty_intervals to PASS, err=%v\n%s", wtErr2, wtOut2)
	}

	mergeRes := callTestRPC(t, clientConn, "r-merge", clefpb.ClefOp_CLEF_OP_SESSION_MERGE, &clefpb.MergeSessionRequest{
		SessionId:       sess.GetId(),
		CommitMessage:   "fix(ledger): resolve interval sorting/boundary and clamp validation",
		CleanupWorktree: true,
	})
	if !mergeRes.GetOk() {
		t.Fatalf("merge worktree failed: %v", mergeRes.GetError())
	}
	var merged clefpb.MergeSessionResponse
	if err := proto.Unmarshal(mergeRes.GetPayload(), &merged); err != nil {
		t.Fatal(err)
	}
	if !merged.GetMerged() {
		t.Fatalf("expected merged=true, got %+v", &merged)
	}

	mainOut, mainErr := runPythonTests(repoDir)
	if mainErr != nil || !strings.Contains(mainOut, "test_empty_intervals") {
		t.Fatalf("expected main repo tests to PASS after merge, err=%v\n%s", mainErr, mainOut)
	}
	t.Logf("[merged main unittest output]\n%s", mainOut)
}
