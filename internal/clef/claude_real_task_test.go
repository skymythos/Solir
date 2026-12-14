package clef

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const claudeWorktreeHelperPy = `#!/usr/bin/python3
import json, sys

def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

args = sys.argv[1:]
resume_idx = args.index("--resume") if "--resume" in args else -1
if resume_idx >= 0:
    _ = sys.stdin.readline()
    emit({"type": "system", "subtype": "init", "session_id": args[resume_idx + 1], "model": "claude-sonnet-4-6"})
    emit({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Resumed cleanly."}}})
    emit({"type": "result", "session_id": args[resume_idx + 1], "result": "Resumed cleanly.", "usage": {"input_tokens": 110, "output_tokens": 18}})
    sys.exit(0)

_ = sys.stdin.readline()
emit({"type": "system", "subtype": "init", "session_id": "claude-wt-99", "model": "claude-sonnet-4-6"})
emit({"type": "control_request", "request_id": "req-edit-1", "request": {"subtype": "can_use_tool", "tool_name": "Edit", "input": {"file_path": "ledger.py"}}})
reply1 = json.loads(sys.stdin.readline())
if reply1.get("response", {}).get("response", {}).get("behavior") != "allow":
    sys.exit(2)

emit({"type": "control_request", "request_id": "req-q-1", "request": {"subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": {"questions": [{"header": "Scope", "question": "Fix clamp too?", "options": [{"label": "Yes", "description": "Fix both"}]}]}}})
reply2 = json.loads(sys.stdin.readline())
ans = reply2.get("response", {}).get("response", {}).get("updatedInput", {}).get("answers", {}).get("Fix clamp too?", "")

fixed_py = """def merge_intervals(intervals):
    if not intervals:
        return []
    ordered = sorted(intervals, key=lambda pair: (pair[0], pair[1]))
    merged = [list(ordered[0])]
    for start, end in ordered[1:]:
        if start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [tuple(pair) for pair in merged]


def clamp_budget(amount, low, high):
    if low > high:
        raise ValueError("low must not exceed high")
    if amount < low:
        return low
    if amount > high:
        return high
    return amount
"""
with open("ledger.py", "w", encoding="utf-8") as fh:
    fh.write(fixed_py)

emit({"type": "assistant", "message": {"model": "claude-sonnet-4-6", "usage": {"input_tokens": 900, "output_tokens": 140}, "content": [{"type": "tool_use", "id": "tu-1", "name": "Edit", "input": {"file_path": "ledger.py", "old_string": "if start < merged[-1][1]:", "new_string": "if start <= merged[-1][1]:"}}]}})
emit({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "tu-1", "content": "Applied edit to ledger.py"}]}})
emit({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Patched ledger.py (" + ans + ")"}}})
emit({"type": "result", "session_id": "claude-wt-99", "result": "Patched ledger.py (" + ans + ")", "usage": {"input_tokens": 900, "output_tokens": 140}})
`

type claudeE2EMetrics struct {
	mu           sync.Mutex
	textChunks   int
	toolCalls    int
	diffBlocks   int
	usageUpdates int
	approvals    int
	userInputs   int
	lastEvent    *clefpb.TurnEvent
}

func (m *claudeE2EMetrics) recordDelta(delta *clefpb.SyncDelta) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch delta.GetOp() {
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_DELTA:
		m.textChunks++
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_USAGE_UPDATED:
		m.usageUpdates++
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_STARTED, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED:
		var blk clefpb.StreamBlock
		if proto.Unmarshal(delta.GetPayload(), &blk) == nil {
			if blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_TOOL_CALL {
				m.toolCalls++
			}
			if blk.GetKind() == clefpb.StreamBlockKind_STREAM_BLOCK_KIND_DIFF {
				m.diffBlocks++
			}
		}
	case clefpb.SyncDeltaOp_SYNC_DELTA_OP_TURN_COMPLETED:
		var tev clefpb.TurnEvent
		if proto.Unmarshal(delta.GetPayload(), &tev) == nil {
			m.lastEvent = &tev
			return true
		}
	}
	return false
}

func TestClaudeWorktreeStreamingApprovalUserInputAndMerge(t *testing.T) {
	if _, err := os.Stat("/usr/bin/python3"); err != nil {
		t.Skip("/usr/bin/python3 required for claude worktree gateway test")
	}
	repoDir := initLiveTestGitRepo(t)
	helperDir := t.TempDir()
	fakeClaude := filepath.Join(helperDir, "claude")
	if err := os.WriteFile(fakeClaude, []byte(claudeWorktreeHelperPy), 0o755); err != nil {
		t.Fatalf("write fake claude helper: %v", err)
	}

	solirHome := t.TempDir()
	gw := openRealCodexGateway(t, solirHome, t.TempDir())
	defer func() {
		if closeErr := gw.Close(); closeErr != nil {
			t.Errorf("close gateway: %v", closeErr)
		}
	}()
	if err := gw.cfg.Tools.SetCustomPath("claude", fakeClaude); err != nil {
		t.Fatalf("SetCustomPath: %v", err)
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubHex := hex.EncodeToString(pub)
	clientConn, cleanup := startPeerPipe(t, gw, PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Claude Parity Mac"},
		DevicePubKeyHex: pubHex,
		Transport:       "unix-socket",
	})
	defer cleanup()

	proj := createClaudeTestProject(t, clientConn, repoDir)
	sess := createClaudeWorktreeSession(t, clientConn, proj.GetId())

	m1 := runClaudeTurnViaGateway(t, clientConn, sess.GetId(), proj.GetId(), "Fix ledger.py bugs", "claude-t1", pubHex, priv)
	if m1.approvals == 0 || m1.userInputs == 0 || m1.diffBlocks == 0 || m1.usageUpdates == 0 {
		t.Fatalf("expected full claude parity signals, got %+v lastErr=%q", m1, m1.lastEvent.GetError())
	}

	m2 := runClaudeTurnViaGateway(t, clientConn, sess.GetId(), proj.GetId(), "Confirm ready", "claude-t2", pubHex, priv)
	if m2.textChunks == 0 || !gw.adapters.HasThread(sess.GetId()) {
		t.Fatalf("expected resumed claude session turn, got metrics=%+v hasThread=%v", m2, gw.adapters.HasThread(sess.GetId()))
	}

	mergeRes := callTestRPC(t, clientConn, "r-claude-merge", clefpb.ClefOp_CLEF_OP_SESSION_MERGE, &clefpb.MergeSessionRequest{
		SessionId:       sess.GetId(),
		CommitMessage:   "fix(ledger): apply claude worktree patch",
		CleanupWorktree: true,
	})
	if !mergeRes.GetOk() {
		t.Fatalf("merge claude worktree failed: %s", mergeRes.GetError())
	}
	out, err := runPythonTests(repoDir)
	if err != nil || !strings.Contains(out, "OK") {
		t.Fatalf("expected merged python tests to pass, err=%v out=%s", err, out)
	}
}

func createClaudeTestProject(t *testing.T, conn net.Conn, repoDir string) *clefpb.Project {
	t.Helper()
	res := callTestRPC(t, conn, "r-claude-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name:            "ledger-claude",
		Dir:             repoDir,
		CoordinatorTool: "claude",
	})
	if !res.GetOk() {
		t.Fatalf("create project failed: %s", res.GetError())
	}
	var proj clefpb.Project
	if err := proto.Unmarshal(res.GetPayload(), &proj); err != nil {
		t.Fatal(err)
	}
	return &proj
}

func createClaudeWorktreeSession(t *testing.T, conn net.Conn, projectID string) *clefpb.Session {
	t.Helper()
	res := callTestRPC(t, conn, "r-claude-sess", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:       "Claude Parity Worktree",
		ProjectId:   projectID,
		ToolId:      "claude",
		UseWorktree: true,
	})
	if !res.GetOk() {
		t.Fatalf("create session failed: %s", res.GetError())
	}
	var sess clefpb.Session
	if err := proto.Unmarshal(res.GetPayload(), &sess); err != nil {
		t.Fatal(err)
	}
	if sess.GetWorktreePath() == "" {
		t.Fatalf("expected isolated worktree path on claude session")
	}
	return &sess
}

func runClaudeTurnViaGateway(
	t *testing.T,
	conn net.Conn,
	sessionID, projectID, prompt, idemKey, pubHex string,
	priv ed25519.PrivateKey,
) *claudeE2EMetrics {
	t.Helper()
	sendRes := callTestRPC(t, conn, "r-send-"+idemKey, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId:      sessionID,
		ProjectId:      projectID,
		ToolId:         "claude",
		Prompt:         prompt,
		IdempotencyKey: idemKey,
	})
	if !sendRes.GetOk() {
		t.Fatalf("send claude prompt failed: %s", sendRes.GetError())
	}
	metrics := &claudeE2EMetrics{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			kind, body, err := bus.DecodeFrame(conn)
			if err != nil {
				return
			}
			if kind == bus.FrameKindRPCReq {
				handleClaudeTestReverseRPC(conn, body, pubHex, priv, metrics)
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
	case <-time.After(20 * time.Second):
		t.Fatalf("timed out waiting for claude turn %s", idemKey)
		return metrics
	}
}

func handleClaudeTestReverseRPC(
	conn net.Conn,
	body []byte,
	pubHex string,
	priv ed25519.PrivateKey,
	metrics *claudeE2EMetrics,
) {
	var rpcReq clefpb.RpcRequest
	if proto.Unmarshal(body, &rpcReq) != nil {
		return
	}
	if rpcReq.GetOp() == clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST {
		metrics.mu.Lock()
		metrics.approvals++
		metrics.mu.Unlock()
		respondCodexTestApproval(conn, body, pubHex, priv)
		return
	}
	if rpcReq.GetOp() != clefpb.ClefOp_CLEF_OP_USER_INPUT_REQUEST {
		return
	}
	var uiReq clefpb.UserInputRequest
	if proto.Unmarshal(rpcReq.GetPayload(), &uiReq) != nil {
		return
	}
	metrics.mu.Lock()
	metrics.userInputs++
	metrics.mu.Unlock()
	answers := make(map[string]*clefpb.UserInputAnswer, len(uiReq.GetQuestions()))
	for _, q := range uiReq.GetQuestions() {
		answers[q.GetId()] = &clefpb.UserInputAnswer{Answers: []string{"Yes"}}
	}
	payload, err := proto.Marshal(&clefpb.UserInputReply{
		RequestId: uiReq.GetRequestId(),
		Answers:   answers,
	})
	if err != nil {
		return
	}
	resBytes, err := proto.Marshal(&clefpb.RpcResponse{
		ReqId:   rpcReq.GetReqId(),
		Ok:      true,
		Payload: payload,
	})
	if err != nil {
		return
	}
	if err := bus.EncodeFrame(conn, bus.FrameKindRPCRes, resBytes); err != nil {
		return
	}
}
