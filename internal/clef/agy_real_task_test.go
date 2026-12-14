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
)

const agyWorktreeHelperPy = `#!/usr/bin/python3
import json, sys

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

func TestAgyACPWorktreeStreamingApprovalElicitationAndMerge(t *testing.T) {
	if _, err := os.Stat("/usr/bin/python3"); err != nil {
		t.Skip("/usr/bin/python3 required for agy worktree gateway test")
	}
	repoDir := initLiveTestGitRepo(t)
	helperDir := t.TempDir()
	fakeAgy := filepath.Join(helperDir, "agy")
	if err := os.WriteFile(fakeAgy, []byte(agyWorktreeHelperPy), 0o755); err != nil {
		t.Fatalf("write fake agy helper: %v", err)
	}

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
	sess := createAgyWorktreeSession(t, clientConn, proj.GetId())

	m1 := runAgyTurnViaGateway(t, clientConn, sess.GetId(), proj.GetId(), "Fix ledger.py bugs", "agy-t1", pubHex, priv, 25*time.Second)
	if m1.approvals == 0 || m1.userInputs == 0 || m1.diffBlocks == 0 || m1.usageUpdates == 0 {
		t.Fatalf("expected full agy parity signals, got %+v lastErr=%q", m1, m1.lastEvent.GetError())
	}

	m2 := runAgyTurnViaGateway(t, clientConn, sess.GetId(), proj.GetId(), "Confirm ready", "agy-t2", pubHex, priv, 25*time.Second)
	if m2.textChunks == 0 || !gw.adapters.HasThread(sess.GetId()) {
		t.Fatalf("expected resumed agy session turn, got metrics=%+v hasThread=%v", m2, gw.adapters.HasThread(sess.GetId()))
	}

	mergeRes := callTestRPC(t, clientConn, "r-agy-merge", clefpb.ClefOp_CLEF_OP_SESSION_MERGE, &clefpb.MergeSessionRequest{
		SessionId:       sess.GetId(),
		CommitMessage:   "fix(ledger): apply agy worktree patch",
		CleanupWorktree: true,
	})
	if !mergeRes.GetOk() {
		t.Fatalf("merge agy worktree failed: %s", mergeRes.GetError())
	}
	out, err := runPythonTests(repoDir)
	if err != nil || !strings.Contains(out, "OK") {
		t.Fatalf("expected merged python tests to pass, err=%v out=%s", err, out)
	}
}

func TestAgyRealCodingTaskThroughGatewayWorktreeAndMerge(t *testing.T) {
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

	importRes := callTestRPC(t, clientConn, "r-agy-import-auth", clefpb.ClefOp_CLEF_OP_SANDBOX_IMPORT_AUTH, &clefpb.ImportAuthRequest{
		ToolId:    "agy",
		ProfileId: "default",
	})
	if !importRes.GetOk() {
		t.Fatalf("import agy keychain auth failed: %s", importRes.GetError())
	}

	proj := createAgyTestProject(t, clientConn, repoDir)
	sess := createAgyWorktreeSession(t, clientConn, proj.GetId())

	prompt := "Fix all bugs in ledger.py so that `python3 -m unittest -v` passes completely. Keep edits minimal and strictly in ledger.py."
	metrics := runAgyTurnViaGateway(t, clientConn, sess.GetId(), proj.GetId(), prompt, "agy-live-1", pubHex, priv, 3*time.Minute)
	if metrics.lastEvent == nil || metrics.lastEvent.GetError() != "" {
		t.Fatalf("live agy turn failed: metrics=%+v err=%q", metrics, metrics.lastEvent.GetError())
	}

	mergeRes := callTestRPC(t, clientConn, "r-agy-live-merge", clefpb.ClefOp_CLEF_OP_SESSION_MERGE, &clefpb.MergeSessionRequest{
		SessionId:       sess.GetId(),
		CommitMessage:   "fix(ledger): apply live agy patch",
		CleanupWorktree: true,
	})
	if !mergeRes.GetOk() {
		t.Fatalf("merge live agy worktree failed: %s", mergeRes.GetError())
	}
	out, err := runPythonTests(repoDir)
	if err != nil || !strings.Contains(out, "OK") {
		t.Fatalf("expected merged live agy python tests to pass, err=%v out=%s", err, out)
	}
}

func createAgyTestProject(t *testing.T, conn net.Conn, repoDir string) *clefpb.Project {
	t.Helper()
	res := callTestRPC(t, conn, "r-agy-proj", clefpb.ClefOp_CLEF_OP_PROJECT_CREATE, &clefpb.CreateProjectRequest{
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

func createAgyWorktreeSession(t *testing.T, conn net.Conn, projectID string) *clefpb.Session {
	t.Helper()
	res := callTestRPC(t, conn, "r-agy-sess", clefpb.ClefOp_CLEF_OP_SESSION_CREATE, &clefpb.CreateSessionRequest{
		Title:       "Agy Parity Worktree",
		ProjectId:   projectID,
		ToolId:      "agy",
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
		t.Fatalf("expected isolated worktree path on agy session")
	}
	return &sess
}

func runAgyTurnViaGateway(
	t *testing.T,
	conn net.Conn,
	sessionID, projectID, prompt, idemKey, pubHex string,
	priv ed25519.PrivateKey,
	timeout time.Duration,
) *claudeE2EMetrics {
	t.Helper()
	sendRes := callTestRPC(t, conn, "r-send-"+idemKey, clefpb.ClefOp_CLEF_OP_SESSION_SEND, &clefpb.SendPromptRequest{
		SessionId:      sessionID,
		ProjectId:      projectID,
		ToolId:         "agy",
		Model:          "auto",
		Effort:         "high",
		Prompt:         prompt,
		IdempotencyKey: idemKey,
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
