package clef

import (
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func mustWriteSessionFixture(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func seedClefSessionImportFixtures(t *testing.T, userHome, projectDir, secretToken string) {
	t.Helper()

	claudePath := filepath.Join(userHome, ".claude", "projects", "demo-repo", "session-1.jsonl")
	claudeJSONL := strings.Join([]string{
		fmt.Sprintf(`{"type":"user","cwd":%q,"timestamp":"2026-04-12T10:00:00Z","message":{"role":"user","content":"Deploy with key %s"}}`, projectDir, secretToken),
		fmt.Sprintf(`{"type":"assistant","cwd":%q,"timestamp":"2026-04-12T10:00:05Z","message":{"role":"assistant","content":[{"type":"text","text":"Verified token %s and finished deploy."}]}}`, projectDir, secretToken),
	}, "\n") + "\n"
	mustWriteSessionFixture(t, claudePath, claudeJSONL)

	codexPath := filepath.Join(userHome, ".codex", "sessions", "2026", "04", "rollout-demo.jsonl")
	codexJSONL := strings.Join([]string{
		`{"timestamp":"2026-04-12T11:00:00Z","type":"session_meta","payload":{"id":"codex-1","cwd":"/unmatched/workspace"}}`,
		`{"timestamp":"2026-04-12T11:00:02Z","type":"event_msg","payload":{"type":"user_message","message":"Check codex pipeline"}}`,
		`{"timestamp":"2026-04-12T11:00:08Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Codex pipeline looks healthy."}]}}`,
	}, "\n") + "\n"
	mustWriteSessionFixture(t, codexPath, codexJSONL)

	agyPath := filepath.Join(userHome, ".gemini", "antigravity-cli", "sessions", "agy-1.json")
	agyJSON := `{
  "id": "agy-1",
  "cwd": "/unmatched/agy",
  "updatedAt": "2026-04-12T12:00:00Z",
  "messages": [
    {"role": "user", "text": "Inspect antigravity config", "timestamp": "2026-04-12T11:59:00Z"},
    {"role": "model", "parts": [{"text": "Antigravity config validated."}], "timestamp": "2026-04-12T12:00:00Z"}
  ]
}`
	mustWriteSessionFixture(t, agyPath, agyJSON)
}

func TestSessionImportPreviewGatedByDiscoveryGrant(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	projectDir := filepath.Join(userHome, "repo-alpha")
	if err := os.MkdirAll(projectDir, 0o700); err != nil {
		t.Fatal(err)
	}
	seedClefSessionImportFixtures(t, userHome, projectDir, "sk-live-secret-token-999999")

	deniedMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW, &clefpb.SessionImportPreviewRequest{})
	if err != nil {
		t.Fatalf("unexpected error on denied preview: %v", err)
	}
	denied := deniedMsg.(*clefpb.SessionImportPreviewResponse)
	if denied.GetDiscoveryGranted() || len(denied.GetCandidates()) != 0 {
		t.Fatalf("expected fail-closed preview without discovery grant, got %+v", denied)
	}

	if _, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY, &clefpb.SessionImportApplyRequest{
		CandidateIds: []string{"extsess:claude:placeholder"},
	}); err == nil {
		t.Fatal("expected apply to fail closed without discovery grant")
	}

	if _, err := gw.cfg.Policy.SetDiscovery(true, false); err != nil {
		t.Fatal(err)
	}
	previewMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW, &clefpb.SessionImportPreviewRequest{})
	if err != nil {
		t.Fatalf("preview after discovery grant failed: %v", err)
	}
	preview := previewMsg.(*clefpb.SessionImportPreviewResponse)
	if !preview.GetDiscoveryGranted() || len(preview.GetCandidates()) != 3 {
		t.Fatalf("expected 3 discovered session candidates after grant, got granted=%v count=%d", preview.GetDiscoveryGranted(), len(preview.GetCandidates()))
	}
}

func TestSessionImportApplyCreatesScrubbedSessionsAndIsIdempotent(t *testing.T) {
	gw, solirHome, userHome := newStageCGateway(t)
	projectDir := filepath.Join(userHome, "repo-alpha")
	if err := os.MkdirAll(projectDir, 0o700); err != nil {
		t.Fatal(err)
	}
	secretToken := "sk-live-secret-token-999999"
	gw.ApplyHostSecrets(map[string]string{"DEPLOY_SECRET": secretToken}, nil)
	seedClefSessionImportFixtures(t, userHome, projectDir, secretToken)

	gw.stateMu.Lock()
	gw.projectsMeta["proj-alpha"] = &clefpb.Project{Id: "proj-alpha", Name: "Alpha", Dir: projectDir}
	gw.stateMu.Unlock()

	if _, err := gw.cfg.Policy.SetDiscovery(true, false); err != nil {
		t.Fatal(err)
	}

	previewMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW, &clefpb.SessionImportPreviewRequest{})
	if err != nil {
		t.Fatal(err)
	}
	preview := previewMsg.(*clefpb.SessionImportPreviewResponse)
	bySource := make(map[string]*clefpb.ExternalSessionCandidate, len(preview.GetCandidates()))
	for _, cand := range preview.GetCandidates() {
		bySource[cand.GetSource()] = cand
		if strings.Contains(cand.GetTitle(), secretToken) || strings.Contains(cand.GetPreview(), secretToken) {
			t.Fatalf("expected preview title/preview scrubbed of secret, got %+v", cand)
		}
	}
	if len(bySource) != 3 {
		t.Fatalf("expected claude, codex, antigravity candidates, got %+v", bySource)
	}

	busCh, unsub := gw.cfg.Bus.Subscribe()
	defer unsub()

	applyMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY, &clefpb.SessionImportApplyRequest{
		CandidateIds: []string{
			bySource["claude"].GetId(),
			bySource["codex"].GetId(),
			bySource["antigravity"].GetId(),
			"extsess:claude:missing-id",
		},
	})
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	applyResp := applyMsg.(*clefpb.SessionImportApplyResponse)
	if applyResp.GetImportedCount() != 3 || applyResp.GetSkippedCount() != 1 || len(applyResp.GetCreatedSessionIds()) != 3 {
		t.Fatalf("unexpected apply response: %+v", applyResp)
	}
	if len(applyResp.GetWarnings()) != 1 {
		t.Fatalf("expected 1 warning for missing candidate, got %+v", applyResp.GetWarnings())
	}

	claudeSessionID := applyResp.GetCreatedSessionIds()[0]
	codexSessionID := applyResp.GetCreatedSessionIds()[1]
	agySessionID := applyResp.GetCreatedSessionIds()[2]

	assertImportedSessionMeta(t, gw, claudeSessionID, "proj-alpha", "claude", secretToken)
	assertImportedSessionMeta(t, gw, codexSessionID, "", "codex", secretToken)
	assertImportedSessionMeta(t, gw, agySessionID, "", "agy", secretToken)

	events, err := gw.cfg.Sessions.Replay(claudeSessionID, 0)
	if err != nil {
		t.Fatalf("replay claude imported session: %v", err)
	}
	if len(events) != 2 {
		t.Fatalf("expected 2 replayed events, got %d", len(events))
	}
	if events[0].Type != "chat.prompt" || events[1].Type != "chat.assistant" {
		t.Fatalf("expected chat.prompt then chat.assistant, got %q then %q", events[0].Type, events[1].Type)
	}
	for _, ev := range events {
		raw := string(ev.Payload)
		if strings.Contains(raw, secretToken) {
			t.Fatalf("secret leaked into sessionlog payload: %s", raw)
		}
		if !strings.Contains(raw, "[REDACTED]") {
			t.Fatalf("expected [REDACTED] in scrubbed sessionlog payload: %s", raw)
		}
	}

	blocksMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_LOAD_BLOCKS, &clefpb.LoadSessionBlocksRequest{
		SessionId: claudeSessionID,
		Limit:     10,
	})
	if err != nil {
		t.Fatalf("load blocks failed: %v", err)
	}
	blocks := blocksMsg.(*clefpb.LoadSessionBlocksResponse).GetBlocks()
	if len(blocks) != 2 || blocks[0].GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_USER || blocks[1].GetRole() != clefpb.StreamBlockRole_STREAM_BLOCK_ROLE_ASSISTANT {
		t.Fatalf("unexpected loaded blocks: %+v", blocks)
	}

	assertSessionUpdatedPublished(t, busCh, claudeSessionID)

	manifestPath := filepath.Join(solirHome, "meta", "imported_sessions.json")
	info, err := os.Stat(manifestPath)
	if err != nil {
		t.Fatalf("expected imported_sessions.json to exist: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 permissions on imported_sessions.json, got %o", info.Mode().Perm())
	}

	rePreviewMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW, &clefpb.SessionImportPreviewRequest{})
	if err != nil {
		t.Fatal(err)
	}
	for _, cand := range rePreviewMsg.(*clefpb.SessionImportPreviewResponse).GetCandidates() {
		if !cand.GetAlreadyImported() {
			t.Fatalf("expected candidate %s to report AlreadyImported=true after apply", cand.GetId())
		}
	}

	reApplyMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY, &clefpb.SessionImportApplyRequest{
		CandidateIds: []string{
			bySource["claude"].GetId(),
			bySource["codex"].GetId(),
			bySource["antigravity"].GetId(),
		},
	})
	if err != nil {
		t.Fatalf("re-apply failed: %v", err)
	}
	reApply := reApplyMsg.(*clefpb.SessionImportApplyResponse)
	if reApply.GetImportedCount() != 0 || reApply.GetSkippedCount() != 3 || len(reApply.GetCreatedSessionIds()) != 0 {
		t.Fatalf("expected idempotent skip on re-apply, got %+v", reApply)
	}
}

func assertImportedSessionMeta(t *testing.T, gw *Gateway, sessionID, wantProjectID, wantToolID, secretToken string) {
	t.Helper()
	sess := gw.sessionSnapshot(sessionID)
	if sess == nil {
		t.Fatalf("missing session %q in gateway state", sessionID)
	}
	if sess.GetProjectId() != wantProjectID {
		t.Fatalf("session %q project_id=%q, want %q", sessionID, sess.GetProjectId(), wantProjectID)
	}
	if sess.GetToolId() != wantToolID {
		t.Fatalf("session %q tool_id=%q, want %q", sessionID, sess.GetToolId(), wantToolID)
	}
	if strings.Contains(sess.GetTitle(), secretToken) {
		t.Fatalf("session %q title leaked secret: %q", sessionID, sess.GetTitle())
	}
	if sess.GetEventCount() != 2 || sess.GetLastSeq() != 2 {
		t.Fatalf("session %q expected event_count=2 last_seq=2, got %d/%d", sessionID, sess.GetEventCount(), sess.GetLastSeq())
	}
}

func assertSessionUpdatedPublished(t *testing.T, busCh <-chan bus.BusEvent, sessionID string) {
	t.Helper()
	for {
		select {
		case ev := <-busCh:
			if ev.Topic == int32(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS) &&
				ev.DeltaOp == int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED) &&
				ev.SessionID == sessionID {
				return
			}
		default:
			t.Fatalf("expected SYNC_DELTA_OP_SESSION_UPDATED event on SYNC_TOPIC_SESSIONS for %q", sessionID)
		}
	}
}

func TestSessionImportApplyExplicitTargetProjectOverride(t *testing.T) {
	gw, _, userHome := newStageCGateway(t)
	projectDir := filepath.Join(userHome, "repo-alpha")
	if err := os.MkdirAll(projectDir, 0o700); err != nil {
		t.Fatal(err)
	}
	seedClefSessionImportFixtures(t, userHome, projectDir, "non-secret-text")
	if _, err := gw.cfg.Policy.SetDiscovery(true, false); err != nil {
		t.Fatal(err)
	}

	previewMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW, &clefpb.SessionImportPreviewRequest{
		Sources: []string{"codex"},
	})
	if err != nil {
		t.Fatal(err)
	}
	cands := previewMsg.(*clefpb.SessionImportPreviewResponse).GetCandidates()
	if len(cands) != 1 {
		t.Fatalf("expected 1 codex candidate, got %d", len(cands))
	}

	target := newOwnershipProject(t, gw, filepath.Join(userHome, "explicit"))
	applyMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY, &clefpb.SessionImportApplyRequest{
		CandidateIds:    []string{cands[0].GetId()},
		TargetProjectId: target.GetId(),
	})
	if err != nil {
		t.Fatal(err)
	}
	resp := applyMsg.(*clefpb.SessionImportApplyResponse)
	if resp.GetImportedCount() != 1 || len(resp.GetCreatedSessionIds()) != 1 {
		t.Fatalf("unexpected apply response: %+v", resp)
	}
	sess := gw.sessionSnapshot(resp.GetCreatedSessionIds()[0])
	if sess == nil || sess.GetProjectId() != target.GetId() || sess.GetToolId() != "codex" {
		t.Fatalf("expected explicit project override and codex, got %+v", sess)
	}
}

func TestSessionImportEnforcesTrustLocalHostOnly(t *testing.T) {
	gw, _, _ := newStageCGateway(t)
	remotePeer := PeerContext{
		Principal:       auth.Principal{Kind: "paired", Name: "Remote Mobile"},
		DevicePubKeyHex: strings.Repeat("c", 64),
		Transport:       "iroh-p2p",
	}
	udsPeer := PeerContext{Transport: "unix-socket"}

	for _, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW,
		clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY,
	} {
		code, reason, _, allowed := AuthorizeOp(remotePeer, op)
		if allowed || code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED || reason != "ERR_NATIVE_HOST_REQUIRED" {
			t.Fatalf("expected remote mobile denied on %s, got allowed=%v code=%v reason=%q", op.String(), allowed, code, reason)
		}
		if code, _, _, allowed := AuthorizeOp(udsPeer, op); !allowed || code != clefpb.StatusCode_STATUS_CODE_OK {
			t.Fatalf("expected unix-socket allowed on %s, got allowed=%v code=%v", op.String(), allowed, code)
		}
	}

	remoteConn := &peerConn{peer: remotePeer}
	if _, err := gw.opSessionImportPreview(context.Background(), remoteConn, &clefpb.RpcRequest{
		ReqId: "direct-remote-preview",
		Op:    clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW,
	}); err == nil {
		t.Fatal("expected opSessionImportPreview handler guard to reject remote transport")
	}
	if _, err := gw.opSessionImportApply(context.Background(), remoteConn, &clefpb.RpcRequest{
		ReqId: "direct-remote-apply",
		Op:    clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY,
	}); err == nil {
		t.Fatal("expected opSessionImportApply handler guard to reject remote transport")
	}

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, remotePeer)
	}()
	defer func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	}()

	for _, op := range []clefpb.ClefOp{
		clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_PREVIEW,
		clefpb.ClefOp_CLEF_OP_SESSION_IMPORT_APPLY,
	} {
		reqBytes, err := proto.Marshal(&clefpb.RpcRequest{
			ReqId: "remote-stream-" + op.String(),
			Op:    op,
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := bus.EncodeFrame(clientPipe, bus.FrameKindRPCReq, reqBytes); err != nil {
			t.Fatalf("EncodeFrame %s: %v", op.String(), err)
		}
		kind, body, err := bus.DecodeFrame(clientPipe)
		if err != nil || kind != bus.FrameKindRPCRes {
			t.Fatalf("DecodeFrame %s: kind=%v err=%v", op.String(), kind, err)
		}
		var rpcRes clefpb.RpcResponse
		if err := proto.Unmarshal(body, &rpcRes); err != nil {
			t.Fatal(err)
		}
		if rpcRes.GetOk() || rpcRes.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED || rpcRes.GetError().GetReason() != "ERR_NATIVE_HOST_REQUIRED" {
			t.Fatalf("expected PERMISSION_DENIED/ERR_NATIVE_HOST_REQUIRED over iroh-p2p for %s, got %+v", op.String(), &rpcRes)
		}
	}
}
