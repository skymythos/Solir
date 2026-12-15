package clef

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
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
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func newToolUpdaterTestGateway(t *testing.T) (*Gateway, *tools.Manager, *sandbox.PolicyStore, string, string) {
	t.Helper()
	solirHome := t.TempDir()
	userHome := t.TempDir()
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	sessions, err := sessionlog.Open(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	toolMgr, err := tools.OpenManager(solirHome, userHome, policy)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Auth:      authMgr,
		Trust:     trust,
		Bus:       bus.NewEventBus(128),
		Sessions:  sessions,
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = gw.Close()
	})
	return gw, toolMgr, policy, solirHome, userHome
}

func findPBToolEntry(t *testing.T, resp *clefpb.ListToolsResponse, id string) *clefpb.ToolEntry {
	t.Helper()
	for _, entry := range resp.GetTools() {
		if entry.GetId() == id {
			return entry
		}
	}
	t.Fatalf("tool %q not found in ListToolsResponse", id)
	return nil
}

func TestClefToolsCheckUpdatesAndListEnrichment(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	gw, toolMgr, _, _, userHome := newToolUpdaterTestGateway(t)

	claudeBin := filepath.Join(userHome, ".local", "bin", "claude")
	if err := os.MkdirAll(filepath.Dir(claudeBin), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(claudeBin, []byte("#!/bin/sh\necho 1.0.0\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := toolMgr.SetCustomPath("claude", claudeBin); err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		versions := map[string]string{
			"/@anthropic-ai/claude-code/latest": "1.4.0",
			"/@openai/codex/latest":             "0.200.0",
		}
		ver, ok := versions[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(map[string]string{"version": ver}); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	}))
	t.Cleanup(srv.Close)

	tr := &http.Transport{DisableKeepAlives: true}
	t.Cleanup(tr.CloseIdleConnections)
	toolMgr.HTTPClient = &http.Client{Transport: tr, Timeout: 5 * time.Second}
	toolMgr.RegistryBaseURL = srv.URL

	syncCh, unsub := gw.cfg.Bus.Subscribe()
	t.Cleanup(unsub)

	msg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_TOOLS_CHECK_UPDATES, &clefpb.CheckToolUpdatesRequest{
		ToolIds:      []string{"claude", "agy"},
		ForceRefresh: true,
	})
	if err != nil {
		t.Fatalf("CLEF_OP_TOOLS_CHECK_UPDATES failed: %v", err)
	}
	resp := msg.(*clefpb.ListToolsResponse)
	claude := findPBToolEntry(t, resp, "claude")
	if claude.GetLatestVersion() != "1.4.0" || !claude.GetUpdateAvailable() || claude.GetCheckedAtUnix() <= 0 || claude.GetUpgradeMethod() != tools.UpgradeMethodSelfUpdate || claude.GetReleaseNotesUrl() == "" {
		t.Fatalf("unexpected enriched claude PB entry: %+v", claude)
	}
	agy := findPBToolEntry(t, resp, "agy")
	if agy.GetReleaseNotesUrl() != "https://antigravity.google/cli" || agy.GetUpdateAvailable() {
		t.Fatalf("unexpected enriched agy PB entry: %+v", agy)
	}

	select {
	case ev := <-syncCh:
		if ev.Topic != int32(clefpb.SyncTopic_SYNC_TOPIC_TOOLS) || ev.DeltaOp != int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED) {
			t.Fatalf("unexpected sync event: topic=%v op=%v", ev.Topic, ev.DeltaOp)
		}
		var delta clefpb.ListToolsResponse
		if err := proto.Unmarshal(ev.RawProto, &delta); err != nil {
			t.Fatal(err)
		}
		if findPBToolEntry(t, &delta, "claude").GetLatestVersion() != "1.4.0" {
			t.Fatalf("expected SYNC_DELTA_OP_TOOL_UPDATED to carry latest_version, got %+v", delta.GetTools())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SYNC_DELTA_OP_TOOL_UPDATED")
	}

	listMsg, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_TOOLS_LIST, nil)
	if err != nil {
		t.Fatalf("CLEF_OP_TOOLS_LIST failed: %v", err)
	}
	listedClaude := findPBToolEntry(t, listMsg.(*clefpb.ListToolsResponse), "claude")
	if listedClaude.GetLatestVersion() != "1.4.0" || !listedClaude.GetUpdateAvailable() || listedClaude.GetUpgradeMethod() != tools.UpgradeMethodSelfUpdate {
		t.Fatalf("expected CLEF_OP_TOOLS_LIST to carry cached update fields, got %+v", listedClaude)
	}

	remotePeer := &peerConn{peer: PeerContext{
		Transport:       "iroh-p2p",
		DevicePubKeyHex: strings.Repeat("b", 64),
	}}
	if _, err := gw.opToolsCheckUpdates(context.Background(), remotePeer, &clefpb.RpcRequest{
		Op: clefpb.ClefOp_CLEF_OP_TOOLS_CHECK_UPDATES,
	}); err == nil {
		t.Fatal("expected remote iroh-p2p peer rejected for CLEF_OP_TOOLS_CHECK_UPDATES")
	}
	if _, err := gw.opToolsUpgrade(context.Background(), remotePeer, &clefpb.RpcRequest{
		Op: clefpb.ClefOp_CLEF_OP_TOOLS_UPGRADE,
	}); err == nil {
		t.Fatal("expected remote iroh-p2p peer rejected for CLEF_OP_TOOLS_UPGRADE")
	}
}

func TestClefToolsUpgradeDesktopAppRejectsWithoutApprovalOrMutation(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	gw, toolMgr, _, _, userHome := newToolUpdaterTestGateway(t)

	bundleBin := filepath.Join(userHome, "Applications", "Codex.app", "Contents", "Resources", "codex")
	if err := os.MkdirAll(filepath.Dir(bundleBin), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bundleBin, []byte("#!/bin/sh\necho 0.170.0\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := toolMgr.SetCustomPath("codex", bundleBin); err != nil {
		t.Fatal(err)
	}

	_, err := invokeDirectOp(t, gw, clefpb.ClefOp_CLEF_OP_TOOLS_UPGRADE, &clefpb.UpgradeToolRequest{
		ToolId: "codex",
	})
	if err == nil {
		t.Fatal("expected desktop_app upgrade to be rejected")
	}
	pbErr := classifyHandlerError(clefpb.ClefOp_CLEF_OP_TOOLS_UPGRADE, err)
	if pbErr.GetCode() != clefpb.StatusCode_STATUS_CODE_FAILED_PRECONDITION || pbErr.GetReason() != "DESKTOP_APP_UPGRADE_MANUAL" {
		t.Fatalf("expected FAILED_PRECONDITION/DESKTOP_APP_UPGRADE_MANUAL, got %+v", pbErr)
	}
	if pbErr.GetMetadata()["release_notes_url"] == "" || pbErr.GetMetadata()["upgrade_method"] != tools.UpgradeMethodDesktopApp {
		t.Fatalf("expected release_notes_url and upgrade_method metadata, got %+v", pbErr.GetMetadata())
	}
}

func respondToApprovalFrame(
	t *testing.T,
	clientConn net.Conn,
	body []byte,
	devPriv ed25519.PrivateKey,
	devPubHex string,
	grant clefpb.GrantScope,
) bool {
	t.Helper()
	var revReq clefpb.RpcRequest
	if err := proto.Unmarshal(body, &revReq); err != nil {
		t.Fatal(err)
	}
	if revReq.GetOp() != clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST {
		return false
	}
	var apReq clefpb.ApprovalRequest
	if err := proto.Unmarshal(revReq.GetPayload(), &apReq); err != nil {
		t.Fatal(err)
	}
	if apReq.GetRiskLevel() != clefpb.RiskLevel_RISK_LEVEL_CRITICAL {
		t.Fatalf("expected RISK_LEVEL_CRITICAL approval, got %v", apReq.GetRiskLevel())
	}
	scopeStr := "deny"
	if grant == clefpb.GrantScope_GRANT_SCOPE_ONCE {
		scopeStr = "once"
	}
	signMsg := auth.ApprovalSignMessage(apReq.GetChallengeHash(), apReq.GetNonce(), scopeStr)
	sigHex := hex.EncodeToString(ed25519.Sign(devPriv, signMsg))
	replyBytes, err := proto.Marshal(&clefpb.ApprovalReply{
		ApprovalId:   apReq.GetApprovalId(),
		GrantScope:   grant,
		PublicKeyHex: devPubHex,
		SignatureHex: sigHex,
		Actor:        "Test TouchID",
	})
	if err != nil {
		t.Fatal(err)
	}
	revResBytes, err := proto.Marshal(&clefpb.RpcResponse{
		ReqId:   revReq.GetReqId(),
		Ok:      true,
		Payload: replyBytes,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(clientConn, bus.FrameKindRPCRes, revResBytes); err != nil {
		t.Fatal(err)
	}
	return true
}

func runUpgradeRPCWithApproval(
	t *testing.T,
	clientConn net.Conn,
	reqID string,
	toolID string,
	devPriv ed25519.PrivateKey,
	devPubHex string,
	grant clefpb.GrantScope,
) (*clefpb.RpcResponse, bool) {
	t.Helper()
	reqPayload, err := proto.Marshal(&clefpb.UpgradeToolRequest{ToolId: toolID})
	if err != nil {
		t.Fatal(err)
	}
	rawReq, err := proto.Marshal(&clefpb.RpcRequest{
		ReqId:   reqID,
		Op:      clefpb.ClefOp_CLEF_OP_TOOLS_UPGRADE,
		Payload: reqPayload,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(clientConn, bus.FrameKindRPCReq, rawReq); err != nil {
		t.Fatal(err)
	}

	var gotApproval bool
	for {
		kind, body, err := bus.DecodeFrame(clientConn)
		if err != nil {
			t.Fatalf("DecodeFrame: %v", err)
		}
		switch kind {
		case bus.FrameKindRPCReq:
			if respondToApprovalFrame(t, clientConn, body, devPriv, devPubHex, grant) {
				gotApproval = true
			}
		case bus.FrameKindRPCRes:
			var res clefpb.RpcResponse
			if err := proto.Unmarshal(body, &res); err != nil {
				t.Fatal(err)
			}
			if res.GetReqId() == reqID {
				return &res, gotApproval
			}
		}
	}
}

func TestClefToolsUpgradeRequiresCriticalApprovalAndStreamsLogs(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	gw, toolMgr, _, _, userHome := newToolUpdaterTestGateway(t)

	verFile := filepath.Join(t.TempDir(), "claude.ver")
	if err := os.WriteFile(verFile, []byte("1.0.0\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	claudeBin := filepath.Join(userHome, ".local", "bin", "claude")
	if err := os.MkdirAll(filepath.Dir(claudeBin), 0o700); err != nil {
		t.Fatal(err)
	}
	script := "#!/bin/sh\nif [ \"$1\" = \"update\" ]; then\n  echo \"starting claude upgrade\"\n  echo \"1.4.0\" > \"" + verFile + "\"\n  echo \"finished claude upgrade\"\n  exit 0\nfi\nIFS= read -r v < \"" + verFile + "\"\necho \"$v\"\n"
	if err := os.WriteFile(claudeBin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := toolMgr.SetCustomPath("claude", claudeBin); err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(map[string]string{"version": "1.4.0"}); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	}))
	t.Cleanup(srv.Close)
	tr := &http.Transport{DisableKeepAlives: true}
	t.Cleanup(tr.CloseIdleConnections)
	toolMgr.HTTPClient = &http.Client{Transport: tr, Timeout: 5 * time.Second}
	toolMgr.RegistryBaseURL = srv.URL

	if _, err := toolMgr.CheckUpdates(context.Background(), []string{"claude"}, true); err != nil {
		t.Fatal(err)
	}

	sockDir, err := os.MkdirTemp("/tmp", "clef-tools-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sockPath := filepath.Join(sockDir, "c.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	devPub, devPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	devPubHex := hex.EncodeToString(devPub)

	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		conn, acceptErr := ln.Accept()
		if acceptErr != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_ = gw.ServeStream(ctx, conn, PeerContext{
			Principal:       auth.Principal{Kind: "local", Name: "Test Host"},
			DevicePubKeyHex: devPubHex,
			Transport:       "unix-socket",
		})
	}()

	clientConn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		_ = clientConn.Close()
		<-serveDone
	})

	denyRes, gotDenyApproval := runUpgradeRPCWithApproval(t, clientConn, "req-upgrade-deny", "claude", devPriv, devPubHex, clefpb.GrantScope_GRANT_SCOPE_DENY)
	if !gotDenyApproval || denyRes.GetOk() {
		t.Fatalf("expected denied critical approval to reject upgrade, gotApproval=%v res=%+v", gotDenyApproval, denyRes)
	}
	verAfterDeny, err := os.ReadFile(verFile)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(verAfterDeny)) != "1.0.0" {
		t.Fatalf("denied upgrade mutated version to %q", string(verAfterDeny))
	}

	syncCh, unsub := gw.cfg.Bus.Subscribe()
	t.Cleanup(unsub)

	rpcRes, gotCriticalApproval := runUpgradeRPCWithApproval(t, clientConn, "req-upgrade-1", "claude", devPriv, devPubHex, clefpb.GrantScope_GRANT_SCOPE_ONCE)
	if !gotCriticalApproval {
		t.Fatal("expected RISK_LEVEL_CRITICAL reverse approval request")
	}
	if !rpcRes.GetOk() {
		t.Fatalf("CLEF_OP_TOOLS_UPGRADE failed: %+v", rpcRes.GetError())
	}
	var listRes clefpb.ListToolsResponse
	if err := proto.Unmarshal(rpcRes.GetPayload(), &listRes); err != nil {
		t.Fatal(err)
	}
	claude := findPBToolEntry(t, &listRes, "claude")
	if claude.GetVersion() != "1.4.0" || claude.GetUpdateAvailable() {
		t.Fatalf("expected upgraded claude 1.4.0 with update_available=false, got %+v", claude)
	}

	var sawLogLine, sawLogDone, sawToolUpdated bool
	deadline := time.After(2 * time.Second)
	for !sawLogLine || !sawLogDone || !sawToolUpdated {
		select {
		case ev := <-syncCh:
			if ev.Topic != int32(clefpb.SyncTopic_SYNC_TOPIC_TOOLS) {
				continue
			}
			if ev.DeltaOp == int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_LOG) {
				var logDelta clefpb.ToolLogDelta
				if err := proto.Unmarshal(ev.RawProto, &logDelta); err != nil {
					t.Fatal(err)
				}
				if logDelta.GetLine() == "starting claude upgrade" {
					sawLogLine = true
				}
				if logDelta.GetDone() && logDelta.GetSuccess() {
					sawLogDone = true
				}
			}
			if ev.DeltaOp == int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_TOOL_UPDATED) {
				sawToolUpdated = true
			}
		case <-deadline:
			t.Fatalf("missing sync deltas: sawLogLine=%v sawLogDone=%v sawToolUpdated=%v", sawLogLine, sawLogDone, sawToolUpdated)
		}
	}
}
