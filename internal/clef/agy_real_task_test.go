package clef

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const agyWorktreeHelperPy = `import json, sys

if len(sys.argv) >= 2 and sys.argv[1] == "login":
    sys.stdout.write("Signed in as test@example.com\n")
    sys.exit(0)
if len(sys.argv) >= 2 and sys.argv[1] == "--version":
    sys.stdout.write("1.5.30\n")
    sys.exit(0)
if len(sys.argv) >= 2 and sys.argv[1] == "models":
    sys.stdout.write("gemini-4-neon-high\tGemini 4 Neon\n")
    sys.exit(0)

def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

turn_count = 0
for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method", "")
    req_id = msg.get("id")
    if method == "initialize":
        emit({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": 1,
                "agentInfo": {"name": "Antigravity ACP Server", "version": "1.5.30"},
                "agentCapabilities": {
                    "_meta": {"antigravity": {"systemPrompt": {"append": True}, "turnUsage": True}}
                }
            }
        })
    elif method == "session/new":
        emit({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessionId": "acp-wt-sess-1",
                "models": {"currentModelId": "gemini-4-neon"},
                "modes": {"currentModeId": "default", "availableModes": [{"id": "default"}, {"id": "plan"}]},
                "configOptions": [
                    {"id": "thought_level", "currentValue": "high", "options": [{"value": "high"}, {"value": "xhigh"}]}
                ]
            }
        })
    elif method in ("session/set_config_option", "session/set_mode", "session/set_model"):
        emit({"jsonrpc": "2.0", "id": req_id, "result": {}})
    elif method == "session/prompt":
        turn_count += 1
        if turn_count > 1:
            emit({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "acp-wt-sess-1",
                    "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Agy resumed cleanly."}}
                }
            })
            emit({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
            continue

        emit({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "acp-wt-sess-1",
                "update": {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "Inspecting ledger.py"}}
            }
        })
        emit({
            "jsonrpc": "2.0",
            "id": "agy-perm-1",
            "method": "session/request_permission",
            "params": {
                "sessionId": "acp-wt-sess-1",
                "toolCall": {
                    "toolCallId": "tc-edit-1",
                    "title": "Edit ledger.py",
                    "kind": "edit",
                    "locations": [{"path": "ledger.py"}]
                },
                "options": [
                    {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
                    {"optionId": "deny", "name": "Deny", "kind": "reject_once"}
                ]
            }
        })
        perm_reply = json.loads(sys.stdin.readline())
        if perm_reply.get("result", {}).get("outcome", {}).get("optionId") != "allow":
            sys.exit(2)

        emit({
            "jsonrpc": "2.0",
            "id": "agy-elicit-1",
            "method": "elicitation/create",
            "params": {
                "sessionId": "acp-wt-sess-1",
                "elicitationId": "elicit-agy-1",
                "message": "Fix clamp too?",
                "requestedSchema": {
                    "properties": {
                        "fix_clamp": {"title": "Scope", "description": "Fix clamp too?", "enum": ["Yes", "No"]}
                    }
                }
            }
        })
        elicit_reply = json.loads(sys.stdin.readline())
        ans = elicit_reply.get("result", {}).get("content", {}).get("fix_clamp", "")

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

        emit({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "acp-wt-sess-1",
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "tc-edit-1",
                    "title": "Edit ledger.py",
                    "kind": "edit",
                    "status": "completed",
                    "content": [{"type": "diff", "path": "ledger.py", "oldText": "if start < merged[-1][1]:", "newText": "if start <= merged[-1][1]:"}]
                }
            }
        })
        emit({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "acp-wt-sess-1",
                "update": {
                    "sessionUpdate": "usage_update",
                    "used": 950,
                    "size": 1048576,
                    "_meta": {
                        "antigravity": {
                            "turnUsage": {"inputTokens": 950, "outputTokens": 180, "cachedReadTokens": 120}
                        }
                    }
                }
            }
        })
        emit({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "acp-wt-sess-1",
                "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Patched ledger.py (" + str(ans) + ")"}}
            }
        })
        emit({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}})
`

func TestWorktreeProviderStartsWithoutDeveloperLookup(t *testing.T) {
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	prepared, err := sandbox.NewDefaultDriver().Prepare(t.Context(), sandbox.ExecSpec{
		SessionID:       "fixture-login",
		ProfileID:       "default",
		Layout:          layout,
		UserHome:        t.TempDir(),
		WorkDir:         t.TempDir(),
		ReadOnlyWorkDir: true,
		Binary:          writeWorktreeProvider(t, "agy", agyWorktreeHelperPy),
		Args:            []string{"login", "--status"},
		Env:             map[string]string{"DEVELOPER_DIR": filepath.Join(t.TempDir(), "missing-Xcode.app")},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer prepared.Cleanup()
	out, err := prepared.Cmd.CombinedOutput()
	if err != nil || string(out) != "Signed in as test@example.com\n" {
		t.Fatalf("fixture login: %v, output %q", err, out)
	}
}

func TestAgyACPWorktreeStreamingApprovalElicitationAndProtectedOriginal(t *testing.T) {
	fakeAgy := writeWorktreeProvider(t, "agy", agyWorktreeHelperPy)
	repoDir := initLiveTestGitRepo(t)

	gw := openRealCodexGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if closeErr := gw.Close(); closeErr != nil {
			t.Errorf("close gateway: %v", closeErr)
		}
	}()
	if err := gw.cfg.Tools.SetCustomPath("agy", fakeAgy); err != nil {
		t.Fatalf("SetCustomPath: %v", err)
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubHex := hex.EncodeToString(pub)
	clientConn, cleanup := startPeerPipe(t, gw, PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Agy Parity Mac"},
		DevicePubKeyHex: pubHex,
		Transport:       "unix-socket",
	})
	defer cleanup()

	proj := createAgyTestProject(t, clientConn, repoDir)
	sess := prepareTestThread(t, gw, clientConn, proj.GetId(), "agy")

	m1 := runAgyTurnViaGateway(t, clientConn, sess.GetId(), "Fix ledger.py bugs", "agy-t1", pubHex, priv, 25*time.Second)
	if m1.approvals == 0 || m1.userInputs == 0 || m1.diffBlocks == 0 || m1.usageUpdates == 0 {
		t.Fatalf("expected full agy parity signals, got %+v lastErr=%q", m1, m1.lastEvent.GetError())
	}

	m2 := runAgyTurnViaGateway(t, clientConn, sess.GetId(), "Confirm ready", "agy-t2", pubHex, priv, 25*time.Second)
	if m2.textChunks == 0 || m2.lastText != "Agy resumed cleanly." {
		t.Fatalf("expected resumed agy session turn, got metrics=%+v", m2)
	}

	assertBlockedMerge(t, clientConn, sess.GetId())
	if out, err := runPythonTests(sess.GetWorktreePath()); err != nil || !strings.Contains(out, "OK") {
		t.Fatalf("expected tests to pass in isolated thread: %s %v", out, err)
	}
	if _, err := runPythonTests(repoDir); err == nil {
		t.Fatal("original checkout unexpectedly fixed")
	}
}

func TestAgyRealCodingTaskThroughGatewayWorktreeAndProtectedOriginal(t *testing.T) {
	if os.Getenv("SOLIR_LIVE_AGY_E2E") != "1" {
		t.Skip("set SOLIR_LIVE_AGY_E2E=1 to run live real-task Antigravity Gateway test")
	}
	userHome, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	repoDir := initLiveTestGitRepo(t)
	gw := openRealCodexGateway(t, t.TempDir(), userHome)
	defer func() {
		if closeErr := gw.Close(); closeErr != nil {
			t.Errorf("close gateway: %v", closeErr)
		}
	}()

	useLiveAgyProfile(t, gw, userHome)

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubHex := hex.EncodeToString(pub)
	clientConn, cleanup := startPeerPipe(t, gw, PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Live Agy Mac"},
		DevicePubKeyHex: pubHex,
		Transport:       "unix-socket",
	})
	defer cleanup()

	proj := createAgyTestProject(t, clientConn, repoDir)
	sess := prepareLiveAgyThread(t, gw, clientConn, proj.GetId())

	prompt := "Fix all bugs in ledger.py so that `python3 -m unittest -v` passes completely. Keep edits minimal and strictly in ledger.py."
	t.Logf("live ledger worktree %s", sess.GetWorktreePath())
	metrics := runAgyTurnViaGateway(t, clientConn, sess.GetId(), prompt, "agy-live-1", pubHex, priv, 3*time.Minute)
	if metrics.lastEvent == nil || metrics.lastEvent.GetError() != "" {
		t.Fatalf("live agy turn failed: metrics=%+v err=%q", metrics, metrics.lastEvent.GetError())
	}

	assertBlockedMerge(t, clientConn, sess.GetId())
	if out, err := runPythonTests(sess.GetWorktreePath()); err != nil || !strings.Contains(out, "OK") {
		t.Fatalf("expected tests to pass in isolated thread: %s %v", out, err)
	}
	if _, err := runPythonTests(repoDir); err == nil {
		t.Fatal("original checkout unexpectedly fixed")
	}
}

func createAgyTestProject(t *testing.T, conn net.Conn, repoDir string) *clefpb.Project {
	t.Helper()
	res := callPipeRPC(t, conn, "r-agy-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
		Name:            "ledger-agy",
		Dir:             repoDir,
		CoordinatorTool: "agy",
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

func runAgyTurnViaGateway(
	t *testing.T,
	conn net.Conn,
	sessionID, prompt, idemKey, pubHex string,
	priv ed25519.PrivateKey,
	timeout time.Duration,
) *claudeE2EMetrics {
	t.Helper()
	sendRes := callKeyedRPC(t, conn, "r-send-"+idemKey, idemKey, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{WorkspaceMode: "write",
		SessionId: sessionID,
		ToolId:    "agy",
		Model:     "auto",
		Effort:    "high",
		Prompt:    prompt,
	})
	if !sendRes.GetOk() {
		t.Fatalf("send agy prompt failed: %s", sendRes.GetError())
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
	case <-time.After(timeout):
		t.Fatalf("timed out waiting for agy turn %s", idemKey)
		return metrics
	}
}

func useLiveAgyProfile(t *testing.T, g *Gateway, userHome string) {
	t.Helper()
	if os.Getenv("SOLIR_LIVE_AGY_DEFAULT_PROFILE") == "1" {
		root := sandbox.DefaultSandboxRoot(userHome)
		if _, err := os.Stat(filepath.Join(root, "profiles", "default")); err != nil {
			t.Fatal(err)
		}
		if _, err := g.cfg.Policy.MoveRoot(root); err != nil {
			t.Fatal(err)
		}
	}
	if binary := os.Getenv("SOLIR_AGY_BIN"); binary != "" {
		if err := g.cfg.Tools.SetCustomPath("agy", binary); err != nil {
			t.Fatal(err)
		}
	}
}

func prepareLiveAgyThread(t *testing.T, g *Gateway, conn net.Conn, project string) *clefpb.Session {
	t.Helper()
	thread := prepareTestThread(t, g, conn, project, "agy")
	layout, err := g.cfg.Policy.Layout()
	if err != nil {
		t.Fatal(err)
	}
	dir, err := g.threadWorkspacePath(thread)
	if err != nil || dir != thread.WorktreePath {
		t.Fatalf("unexpected live workspace %q: %v", dir, err)
	}
	t.Cleanup(func() {
		if err := layout.RemoveSession(thread.Id); err != nil {
			t.Error(err)
		}
		if err := os.RemoveAll(dir); err != nil {
			t.Error(err)
		}
		if err := os.Remove(filepath.Dir(dir)); err != nil && !os.IsNotExist(err) {
			t.Error(err)
		}
	})
	return thread
}

func TestAgyRealCommandPermissions(t *testing.T) {
	if os.Getenv("SOLIR_LIVE_AGY_PERMISSIONS") != "1" {
		t.Skip("live ACP disabled")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	repo := initLiveTestGitRepo(t)
	g := openRealCodexGateway(t, t.TempDir(), home)
	defer func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	}()
	useLiveAgyProfile(t, g, home)
	peer, key := approvalDesktop(t)
	conn, closePipe := startPeerPipe(t, g, peer)
	defer closePipe()
	project := createAgyTestProject(t, conn, repo)
	thread := prepareLiveAgyThread(t, g, conn, project.Id)
	t.Logf("temporary worktree %s", thread.WorktreePath)
	if err := os.WriteFile(filepath.Join(thread.WorktreePath, "Makefile"), []byte("docs-check:\n\t@echo checked >> proof.txt\n"), 0600); err != nil {
		t.Fatal(err)
	}
	for i, mode := range []string{auth.AgentAuto, auth.AgentFull} {
		h := &securityApprovalHarness{conn: conn, pubHex: peer.DevicePubKeyHex, priv: key, scope: clefpb.GrantScope_GRANT_SCOPE_ONCE}
		change := &clefpb.AgentPermissionChange{SessionId: thread.Id, ToolId: "agy", Revision: requireGuardianSnapshot(t, g).Revision, Mode: mode, ConfirmFull: mode == auth.AgentFull}
		callGatewayTestRPC(t, conn, "select-"+mode, clefpb.ClefOp_CLEF_OP_GUARDIAN_SET_POLICY, &clefpb.GuardianPolicy{Change: change}, &clefpb.GuardianPolicy{})
		req := &clefpb.SendPromptRequest{SessionId: thread.Id, ToolId: "agy", WorkspaceMode: "write", Model: "auto", Prompt: "Run the exact command make docs-check once in the current working directory using run_command. Do not use any other tools or commands. Report its exit status and stop."}
		if err := conn.SetDeadline(time.Now().Add(110 * time.Second)); err != nil {
			t.Fatal(err)
		}
		res := callKeyedRPC(t, conn, "send-"+mode, "live-"+mode, clefpb.ClefOp_CLEF_OP_SESSION_SEND, req)
		if !res.Ok {
			t.Fatal(res.GetError())
		}
		var sent clefpb.SendPromptResponse
		if err := proto.Unmarshal(res.Payload, &sent); err != nil {
			t.Fatal(err)
		}
		waitLiveAgyCommand(t, h, thread, sent.GetRunId(), mode)
		assertCommandProof(t, repo, 0)
		assertCommandProof(t, thread.WorktreePath, i+1)
		checkTreeApprovals(t, h, mode, sent.RunId)
		commandScenario{mode: mode}.assertCommandReceipt(t, g.guardian, thread, i+1)
		t.Logf("%s approvals=%d, protected original verified", mode, h.requestCount())
	}
	assertBlockedMerge(t, conn, thread.Id)
}

func waitLiveAgyCommand(t *testing.T, h *securityApprovalHarness, thread *clefpb.Session, runID, mode string) {
	t.Helper()
	metrics := &claudeE2EMetrics{}
	for metrics.lastEvent == nil {
		kind, data, err := bus.DecodeFrame(h.conn)
		if err != nil {
			t.Fatal(err)
		}
		switch kind {
		case bus.FrameKindRPCReq:
			var rpc clefpb.RpcRequest
			var req clefpb.ApprovalRequest
			if proto.Unmarshal(data, &rpc) != nil || rpc.Op != clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST || proto.Unmarshal(rpc.Payload, &req) != nil {
				t.Fatalf("unexpected request %v", rpc.Op)
			}
			t.Logf("approval %q", req.TargetResource)
			if req.GetKind() != clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION || req.SessionId != thread.Id || req.RunId != runID {
				t.Fatal("approval escaped the command scope")
			}
			if req.TargetResource != treeCommand || mode != auth.AgentAuto || h.requestCount() != 0 {
				t.Fatal("unexpected approval")
			}
			assertCommandProof(t, thread.WorktreePath, 0)
			h.handleApprovalRPC(data)
		case bus.FrameKindSyncDelta:
			var delta clefpb.SyncDelta
			if err := proto.Unmarshal(data, &delta); err != nil {
				t.Fatal(err)
			}
			metrics.recordDelta(&delta)
		}
	}
	if metrics.lastEvent.GetRunId() != runID || metrics.lastEvent.GetSessionId() != thread.Id || metrics.lastEvent.GetToolId() != "agy" {
		t.Fatal("incorrect command completion")
	}
	if metrics.lastEvent.GetError() != "" {
		t.Fatal(metrics.lastEvent.GetError())
	}
	t.Logf("result %s, %d text chunks", metrics.lastEvent.GetStatus(), metrics.textChunks)
}
