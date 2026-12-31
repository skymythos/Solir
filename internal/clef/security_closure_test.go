package clef

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type securityApprovalHarness struct {
	conn     net.Conn
	stop     func()
	pubHex   string
	priv     ed25519.PrivateKey
	mu       sync.Mutex
	scope    clefpb.GrantScope
	requests []*clefpb.ApprovalRequest
	ptyOut   map[string]*strings.Builder
	ptyWake  chan struct{}
	reqCh    chan *clefpb.ApprovalRequest
	done     chan struct{}
}

func startSecurityApprovalHarness(t *testing.T, gw *Gateway, initialScope clefpb.GrantScope) *securityApprovalHarness {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubHex := hex.EncodeToString(pub)
	clientConn, stopPipe := startPeerPipe(t, gw, PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Security Test Host"},
		DevicePubKeyHex: pubHex,
		Transport:       "unix-socket",
	})
	if res := callPipeRPC(t, clientConn, "ready", clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{}); !res.GetOk() {
		t.Fatal(res.GetError())
	}
	h := &securityApprovalHarness{
		conn:    clientConn,
		stop:    stopPipe,
		pubHex:  pubHex,
		priv:    priv,
		scope:   initialScope,
		ptyOut:  make(map[string]*strings.Builder),
		ptyWake: make(chan struct{}, 32),
		reqCh:   make(chan *clefpb.ApprovalRequest, 16),
		done:    make(chan struct{}),
	}
	go h.readLoop()
	return h
}

func (h *securityApprovalHarness) setScope(scope clefpb.GrantScope) {
	h.mu.Lock()
	h.scope = scope
	h.mu.Unlock()
}

func (h *securityApprovalHarness) requestCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.requests)
}

func (h *securityApprovalHarness) waitApprovalRequest(t *testing.T, timeout time.Duration) *clefpb.ApprovalRequest {
	t.Helper()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case req := <-h.reqCh:
		return req
	case <-timer.C:
		t.Fatalf("timed out waiting for approval request after %s", timeout)
		return nil
	}
}

func (h *securityApprovalHarness) close() {
	h.stop()
	<-h.done
}

func (h *securityApprovalHarness) readLoop() {
	defer close(h.done)
	for {
		kind, body, err := bus.DecodeFrame(h.conn)
		if err != nil {
			return
		}
		if kind == bus.FrameKindPTYChunk {
			h.recordPTYChunk(body)
			continue
		}
		if kind == bus.FrameKindRPCReq {
			h.handleApprovalRPC(body)
		}
	}
}

func (h *securityApprovalHarness) recordPTYChunk(body []byte) {
	sid, chunk, err := bus.DecodeBinaryChunk(body)
	if err != nil {
		return
	}
	h.mu.Lock()
	b := h.ptyOut[sid]
	if b == nil {
		b = &strings.Builder{}
		h.ptyOut[sid] = b
	}
	b.Write(chunk)
	h.mu.Unlock()
	select {
	case h.ptyWake <- struct{}{}:
	default:
	}
}

func (h *securityApprovalHarness) waitPTYOutput(t *testing.T, sid, substr string, timeout time.Duration) string {
	t.Helper()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		h.mu.Lock()
		var cur string
		if b := h.ptyOut[sid]; b != nil {
			cur = b.String()
		}
		h.mu.Unlock()
		if strings.Contains(cur, substr) {
			return cur
		}
		select {
		case <-h.ptyWake:
		case <-timer.C:
			t.Fatalf("timed out waiting for %q in pty %s output, got %q", substr, sid, cur)
		}
	}
}

func (h *securityApprovalHarness) handleApprovalRPC(body []byte) {
	var kReq clefpb.RpcRequest
	if proto.Unmarshal(body, &kReq) != nil || kReq.GetOp() != clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST {
		return
	}
	var apReq clefpb.ApprovalRequest
	if proto.Unmarshal(kReq.GetPayload(), &apReq) != nil {
		return
	}
	h.mu.Lock()
	scope := h.scope
	h.requests = append(h.requests, &apReq)
	h.mu.Unlock()
	select {
	case h.reqCh <- &apReq:
	default:
	}
	msg := auth.ApprovalSignMessage(apReq.GetChallengeHash(), apReq.GetNonce(), projection.GrantScopeName(scope))
	sig := ed25519.Sign(h.priv, msg)
	replyBytes, err := proto.Marshal(&clefpb.ApprovalReply{
		ApprovalId:   apReq.GetApprovalId(),
		GrantScope:   scope,
		PublicKeyHex: h.pubHex,
		SignatureHex: hex.EncodeToString(sig),
		Actor:        "Security Test Host",
	})
	if err != nil {
		return
	}
	resBytes, err := proto.Marshal(&clefpb.RpcResponse{
		ReqId:   kReq.GetReqId(),
		Ok:      true,
		Payload: replyBytes,
	})
	if err != nil {
		return
	}
	if err := bus.EncodeFrame(h.conn, bus.FrameKindRPCRes, resBytes); err != nil {
		return
	}
}

func waitForAuditSync(t *testing.T, ch <-chan bus.BusEvent, wantAction string, timeout time.Duration) *clefpb.AuditReceipt {
	t.Helper()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case ev := <-ch:
			if ev.DeltaOp != int32(clefpb.SyncDeltaOp_SYNC_DELTA_OP_AUDIT_RECORDED) {
				continue
			}
			var rec clefpb.AuditReceipt
			if proto.Unmarshal(ev.RawProto, &rec) == nil && rec.GetActionKind() == wantAction {
				return &rec
			}
		case <-timer.C:
			t.Fatalf("timed out waiting for audit sync event %q", wantAction)
		}
	}
}

func TestRememberedApprovalScopeAndRevocation(t *testing.T) {
	home := t.TempDir()
	g := openStageATestGateway(t, home, t.TempDir())
	defer func() {
		if err := g.Close(); err != nil {
			t.Error(err)
		}
	}()
	host := startSecurityApprovalHarness(t, g, clefpb.GrantScope_GRANT_SCOPE_PROJECT)
	defer host.close()
	ask := func(id, sid, runtime, target string) clefpb.GrantScope {
		t.Helper()
		req := &clefpb.ApprovalRequest{ApprovalId: id, SessionId: sid, ProjectId: "p", Kind: clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION, RiskLevel: clefpb.RiskLevel_RISK_LEVEL_HIGH, TargetResource: target, ImpactScope: "edit"}
		reply, _, err := g.requestApproval(t.Context(), nil, req, runtime, "file_change")
		if err != nil {
			t.Fatal(err)
		}
		return reply.GetGrantScope()
	}
	if ask("first", "a", "agy", "one.go") != clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		t.Fatal("grant not saved")
	}
	host.setScope(clefpb.GrantScope_GRANT_SCOPE_DENY)
	ledger, err := auth.OpenTrustLedger(home)
	if err != nil {
		t.Fatal(err)
	}
	if len(ledger.List()) != 1 {
		t.Fatal("missing persisted rule")
	}
	rule := ledger.List()[0]
	if ask("repeat", "a", "agy", "one.go") != clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		t.Fatal("exact grant not reused")
	}
	g.turnModes.Store("a", "write")
	if ask("wider", "a", "agy", "one.go") != clefpb.GrantScope_GRANT_SCOPE_DENY {
		t.Fatal("approval reused across access levels")
	}
	g.turnModes.Delete("a")
	for i, test := range [][3]string{{"b", "agy", "one.go"}, {"a", "codex", "one.go"}, {"a", "agy", "two.go"}} {
		if ask(fmt.Sprint(i), test[0], test[1], test[2]) != clefpb.GrantScope_GRANT_SCOPE_DENY {
			t.Fatal("approval escaped scope")
		}
	}
	if _, err := g.trustLedger.SetTrust(rule.ID, rule.Kind, rule.SubjectPath, rule.ContentSHA256, false, rule.Capabilities); err != nil {
		t.Fatal(err)
	}
	if ask("revoked", "a", "agy", "one.go") != clefpb.GrantScope_GRANT_SCOPE_DENY {
		t.Fatal("revoked rule still effective")
	}
}

func TestSecurityClosureGuardianNormalizationTransportAndDomainElevation(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	gw := openStageATestGateway(t, solirHome, userHome)
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	if err := gw.guardian.SetPolicy(auth.GuardianPolicy{
		Enabled:                     true,
		AllowLowRiskWorkspaceReads:  true,
		AllowLowRiskWorkspaceWrites: true,
	}); err != nil {
		t.Fatalf("SetPolicy: %v", err)
	}

	actionCases := map[string]string{
		"read":              "workspace_read",
		"search":            "workspace_read",
		"workspace_read":    "workspace_read",
		"file_change":       "workspace_write",
		"edit":              "workspace_write",
		"write":             "workspace_write",
		"workspace_write":   "workspace_write",
		"command_execution": "command_execution",
		"permissions":       "permissions",
		"tool_execution":    "tool_execution",
	}
	for rawKind, want := range actionCases {
		got := (adapters.ApprovalPrompt{Kind: rawKind}).ActionKind()
		if got != want {
			t.Fatalf("ActionKind(%q) = %q, want %q", rawKind, got, want)
		}
	}

	localConn := &peerConn{peer: PeerContext{Transport: "unix-socket"}}
	pipeConn := &peerConn{peer: PeerContext{Transport: "named-pipe"}}
	pairedConn := &peerConn{peer: PeerContext{Transport: "iroh-p2p", DevicePubKeyHex: strings.Repeat("a", 64)}}
	unpairedConn := &peerConn{peer: PeerContext{Transport: "iroh-p2p"}}
	if peerTransportName(localConn) != "unix-socket" || peerTransportName(pipeConn) != "unix-socket" {
		t.Fatalf("expected local IPC transports to resolve to unix-socket")
	}
	if peerTransportName(pairedConn) != "paired-p2p" {
		t.Fatalf("expected paired p2p transport, got %q", peerTransportName(pairedConn))
	}
	if peerTransportName(unpairedConn) != "unpaired" || peerTransportName(nil) != "unpaired" {
		t.Fatalf("expected unpaired transport for nil/unpaired peer")
	}

	localBridge := newStructuredStreamBridge(gw, context.Background(), localConn, "sess-g1", "proj-g1", "run-1", "claude", "", "blk-1")
	localBridge.ctx = context.WithValue(localBridge.ctx, agentRunKey{}, agentRun{mode: auth.AgentAuto})
	localBridge.workDir = t.TempDir()
	if dec, ok := evaluateFixtureAction(localBridge, adapters.ApprovalPrompt{Kind: "read", Target: "gateway.go", VerifiedPath: "gateway.go"}); !ok || dec != "accept" {
		t.Fatalf("expected workspace_read auto-allow over local IPC, got dec=%q ok=%v", dec, ok)
	}
	if dec, ok := evaluateFixtureAction(localBridge, adapters.ApprovalPrompt{Kind: "file_change", Target: "README.md", VerifiedPath: "README.md"}); !ok || dec != "accept" {
		t.Fatalf("expected workspace_write auto-allow over local IPC, got dec=%q ok=%v", dec, ok)
	}
	if dec, ok := evaluateFixtureAction(localBridge, adapters.ApprovalPrompt{Kind: "command_execution", Target: "go test ./..."}); ok || dec != "" {
		t.Fatalf("expected command_execution to escalate to human, got dec=%q ok=%v", dec, ok)
	}
	if dec, ok := evaluateFixtureAction(localBridge, adapters.ApprovalPrompt{Kind: "read", Target: filepath.Join(userHome, ".ssh", "id_ed25519")}); ok || dec != "" {
		t.Fatalf("expected protected path read to escalate to human, got dec=%q ok=%v", dec, ok)
	}

	pairedBridge := newStructuredStreamBridge(gw, context.Background(), pairedConn, "sess-g2", "proj-g1", "run-2", "claude", "", "blk-2")
	if dec, ok := evaluateFixtureAction(pairedBridge, adapters.ApprovalPrompt{Kind: "workspace_read", Target: "README.md"}); ok || dec != "" {
		t.Fatalf("expected non-local paired-p2p transport to trigger Guardian redline escalation, got dec=%q ok=%v", dec, ok)
	}
	pairedReceipts := gw.guardian.ListReceipts(1, "sess-g2")
	if len(pairedReceipts) != 1 || pairedReceipts[0].Decision != auth.GuardianEscalateHuman || pairedReceipts[0].Reviewer != "kernel_redline" || pairedReceipts[0].RiskLevel != "critical" {
		t.Fatalf("unexpected paired-p2p redline receipt: %+v", pairedReceipts)
	}
	if !gw.guardian.VerifyReceipt(pairedReceipts[0]) {
		t.Fatalf("expected paired-p2p redline receipt signature to verify")
	}

	nilBridge := newStructuredStreamBridge(gw, context.Background(), nil, "sess-g3", "proj-g1", "run-3", "claude", "", "blk-3")
	if dec, ok := evaluateFixtureAction(nilBridge, adapters.ApprovalPrompt{Kind: "workspace_write", Target: "README.md"}); ok || dec != "" {
		t.Fatalf("expected nil conn unpaired transport to escalate, got dec=%q ok=%v", dec, ok)
	}

	busCh, unsub := gw.cfg.Bus.Subscribe()
	defer unsub()
	harness := startSecurityApprovalHarness(t, gw, clefpb.GrantScope_GRANT_SCOPE_ONCE)
	defer harness.close()

	scope, err := gw.handleDomainElevation(context.Background(), "api.custom-vendor.example", "proj-g1")
	if err != nil || scope != sandbox.ScopeOnce {
		t.Fatalf("handleDomainElevation failed: scope=%v err=%v", scope, err)
	}
	auditEv := waitForAuditSync(t, busCh, "network_elevation", 2*time.Second)
	if auditEv.GetTargetResource() != "api.custom-vendor.example" || auditEv.GetRiskLevel() != clefpb.RiskLevel_RISK_LEVEL_CRITICAL || auditEv.GetDecision() != clefpb.GuardianDecisionKind_GUARDIAN_DECISION_KIND_ESCALATE_HUMAN {
		t.Fatalf("unexpected network_elevation audit sync event: %+v", auditEv)
	}
}

func TestSecurityClosurePTYWriteStdinHardDenyApprovalAndCoordinatorTools(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix pty test")
	}
	solirHome := t.TempDir()
	userHome := t.TempDir()
	proj1Dir := filepath.Join(t.TempDir(), "proj1")
	proj2Dir := filepath.Join(t.TempDir(), "proj2")
	for _, d := range []string{proj1Dir, proj2Dir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}

	gw := openStageATestGateway(t, solirHome, userHome)
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	gw.stateMu.Lock()
	gw.projectsMeta["proj-pty-1"] = &clefpb.Project{Id: "proj-pty-1", Name: "P1", Dir: proj1Dir, MainSessionId: "sess-pty-main"}
	gw.projectsMeta["proj-pty-2"] = &clefpb.Project{Id: "proj-pty-2", Name: "P2", Dir: proj2Dir, MainSessionId: "sess-pty-main2"}
	gw.sessionsMeta["sess-pty-main"] = &clefpb.Session{Id: "sess-pty-main", ProjectId: "proj-pty-1", ToolId: "claude"}
	gw.stateMu.Unlock()

	for _, spawnIn := range []sandbox.PtySpawnInput{
		{SessionID: "pty-sb-p1", ProjectID: "proj-pty-1", Cwd: proj1Dir, Profile: sandbox.PtyProfileSandboxed, Shell: "/bin/sh"},
		{SessionID: "pty-sb-p2", ProjectID: "proj-pty-2", Cwd: proj2Dir, Profile: sandbox.PtyProfileSandboxed, Shell: "/bin/sh"},
		{SessionID: "pty-host-p1", ProjectID: "proj-pty-1", Cwd: proj1Dir, Profile: sandbox.PtyProfileHostShell, Shell: "/bin/sh"},
	} {
		if _, err := gw.pty.Spawn(context.Background(), spawnIn); err != nil {
			t.Fatalf("spawn %s: %v", spawnIn.SessionID, err)
		}
	}

	harness := startSecurityApprovalHarness(t, gw, clefpb.GrantScope_GRANT_SCOPE_ONCE)
	defer harness.close()

	listRes, err := gw.executeCoordinatorTool(context.Background(), "proj-pty-1", "sess-pty-main", "project_pty_list", json.RawMessage(`{}`))
	if err != nil {
		t.Fatalf("project_pty_list: %v", err)
	}
	var listed struct {
		Sessions []struct {
			SessionID string `json:"session_id"`
			ProjectID string `json:"project_id"`
			Profile   string `json:"profile"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal([]byte(listRes.Content[0].Text), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Sessions) != 1 || listed.Sessions[0].SessionID != "pty-sb-p1" || listed.Sessions[0].Profile != string(sandbox.PtyProfileSandboxed) {
		t.Fatalf("expected only sandboxed pty-sb-p1 for proj-pty-1, got %+v", listed.Sessions)
	}

	nulErr := gw.PTYAgentView().Write(context.Background(), "pty-sb-p1", []byte("echo bad\x00nul\n"))
	if !errors.Is(nulErr, sandbox.ErrPTYWriteNULBytes) || !errors.Is(nulErr, sandbox.ErrPTYWriteDenied) {
		t.Fatalf("expected hard-deny ErrPTYWriteNULBytes, got %v", nulErr)
	}
	if harness.requestCount() != 0 {
		t.Fatalf("NUL byte hard-deny must never trigger interactive approval, got %d requests", harness.requestCount())
	}

	hostErr := gw.evaluateAgentPTYWriteStdin(context.Background(), sandbox.PtySessionInfo{
		SessionID:        "pty-host-p1",
		ProjectID:        "proj-pty-1",
		Profile:          sandbox.PtyProfileHostShell,
		SandboxAutoAllow: true,
	}, []byte("id\n"))
	if !errors.Is(hostErr, sandbox.ErrPTYWriteNonSandboxed) || !errors.Is(hostErr, sandbox.ErrPTYWriteDenied) {
		t.Fatalf("expected hard-deny ErrPTYWriteNonSandboxed, got %v", hostErr)
	}
	if harness.requestCount() != 0 {
		t.Fatalf("non-sandboxed hard-deny must never trigger interactive approval, got %d requests", harness.requestCount())
	}

	for _, badPTY := range []string{"pty-host-p1", "pty-sb-p2"} {
		inBytes, _ := json.Marshal(map[string]any{"pty_session_id": badPTY, "input": "echo blocked\n"})
		if _, err := gw.executeCoordinatorTool(context.Background(), "proj-pty-1", "sess-pty-main", "project_pty_write_stdin", inBytes); err == nil {
			t.Fatalf("expected project_pty_write_stdin to reject %s", badPTY)
		}
	}

	harness.setScope(clefpb.GrantScope_GRANT_SCOPE_DENY)
	denyErr := gw.PTYAgentView().Write(context.Background(), "pty-sb-p1", []byte("printf 'DENIED_WRITE\\n'\n"))
	if !errors.Is(denyErr, sandbox.ErrPTYWriteApprovalRequired) || !errors.Is(denyErr, sandbox.ErrPTYWriteDenied) {
		t.Fatalf("expected ErrPTYWriteApprovalRequired on decline, got %v", denyErr)
	}
	apReq := harness.waitApprovalRequest(t, 10*time.Second)
	if apReq.GetKind() != clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION ||
		apReq.GetRiskLevel() != clefpb.RiskLevel_RISK_LEVEL_CRITICAL ||
		apReq.GetTargetResource() != "pty:pty-sb-p1" ||
		apReq.GetAllowRememberForProject() {
		t.Fatalf("unexpected PTY approval request metadata: %+v", apReq)
	}

	harness.setScope(clefpb.GrantScope_GRANT_SCOPE_ONCE)
	allowIn, _ := json.Marshal(map[string]any{
		"pty_session_id": "pty-sb-p1",
		"input":          "printf 'PTY_APPROVED_%s\\n' OK\n",
	})
	if _, err := gw.executeCoordinatorTool(context.Background(), "proj-pty-1", "sess-pty-main", "project_pty_write_stdin", allowIn); err != nil {
		t.Fatalf("expected approved project_pty_write_stdin to succeed, got %v", err)
	}
	out := harness.waitPTYOutput(t, "pty-sb-p1", "PTY_APPROVED_OK", 5*time.Second)
	if strings.Contains(out, "DENIED_WRITE") {
		t.Fatalf("declined write unexpectedly executed in PTY output: %q", out)
	}

	receipts := gw.guardian.ListReceipts(10, "pty-sb-p1")
	if len(receipts) < 2 || receipts[0].ActionKind != "pty_write_stdin" {
		t.Fatalf("expected pty_write_stdin audit receipts recorded, got %+v", receipts)
	}
}

func TestSecurityClosureToolRelayIssuanceRoundtripAndSessionRevocation(t *testing.T) {
	const upstreamSecret = "sk-relay-upstream-secret-77777"
	const configuredRelaySecret = "sk-relay-configured-secret-88888"

	var gotAuth string
	var gotGrantHdr string
	var gotLeaseHdr string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotGrantHdr = r.Header.Get(sandbox.RelayGrantHeader)
		gotLeaseHdr = r.Header.Get(sandbox.RelayLeaseHeader)
		w.Header().Set("X-Upstream-Echo", "leak="+upstreamSecret)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true,"echo":"` + upstreamSecret + `"}`))
	}))
	defer upstream.Close()

	solirHome := t.TempDir()
	userHome := t.TempDir()
	projDir := filepath.Join(t.TempDir(), "relay-proj")
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	gw := openStageATestGateway(t, solirHome, userHome)
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()

	gw.ApplyHostSecrets(map[string]string{
		"vendor_api_key": upstreamSecret,
		"relay:crm":      configuredRelaySecret,
		"relay_url:crm":  "https://api.github.com/crm",
	}, nil)

	gw.stateMu.Lock()
	gw.projectsMeta["proj-relay"] = &clefpb.Project{Id: "proj-relay", Name: "RelayProj", Dir: projDir, MainSessionId: "sess-relay-main"}
	gw.sessionsMeta["sess-relay-turn"] = &clefpb.Session{Id: "sess-relay-turn", ProjectId: "proj-relay"}
	gw.sessionsMeta["sess-relay-delete"] = &clefpb.Session{Id: "sess-relay-delete", ProjectId: "proj-relay"}
	gw.sessionsMeta["sess-relay-main"] = &clefpb.Session{Id: "sess-relay-main", ProjectId: "proj-relay", ToolId: "claude"}
	gw.stateMu.Unlock()

	envOverlay := buildToolEnvOverlay(map[string]string{}, ComputerUseEndpoint{}, gw.RuntimeSecrets(), nil)
	gw.attachToolRelayEnv("sess-relay-env", envOverlay)
	if envOverlay["SOLIR_TOOL_RELAY_URL"] != gw.relay.Endpoint() {
		t.Fatalf("expected SOLIR_TOOL_RELAY_URL=%q, got %q", gw.relay.Endpoint(), envOverlay["SOLIR_TOOL_RELAY_URL"])
	}
	if envOverlay["SOLIR_TOOL_RELAY_GRANT_CRM"] == "" || envOverlay["SOLIR_TOOL_RELAY_LEASE_CRM"] == "" {
		t.Fatalf("expected ephemeral relay grant/lease env vars for relay:crm, got %+v", envOverlay)
	}
	for k, v := range envOverlay {
		if strings.HasPrefix(k, RelaySecretKeyPrefix) || strings.Contains(v, configuredRelaySecret) {
			t.Fatalf("raw relay secret leaked into agent env key=%q", k)
		}
	}
	if scrubbed := gw.scrubber.ScrubString("lease=" + envOverlay["SOLIR_TOOL_RELAY_LEASE_CRM"]); strings.Contains(scrubbed, envOverlay["SOLIR_TOOL_RELAY_LEASE_CRM"]) {
		t.Fatalf("expected relay lease token registered in SecretScrubber, got %q", scrubbed)
	}

	harness := startSecurityApprovalHarness(t, gw, clefpb.GrantScope_GRANT_SCOPE_ONCE)
	defer harness.close()

	badRefIn, _ := json.Marshal(map[string]any{"target_url": "https://api.github.com", "secret_key_ref": "does_not_exist"})
	if _, err := gw.executeCoordinatorTool(context.Background(), "proj-relay", "sess-relay-main", "tool_relay_request_grant", badRefIn); err == nil {
		t.Fatal("expected missing secret_key_ref to fail")
	}

	ssrfIn, _ := json.Marshal(map[string]any{"target_url": "http://127.0.0.1:8080/v1", "secret_key_ref": "vendor_api_key"})
	if _, err := gw.executeCoordinatorTool(context.Background(), "proj-relay", "sess-relay-main", "tool_relay_request_grant", ssrfIn); err == nil {
		t.Fatal("expected SSRF loopback target_url to fail in tool_relay_request_grant")
	}

	grantIn, _ := json.Marshal(map[string]any{
		"target_url":          "https://api.custom-relay.example/v1",
		"secret_key_ref":      "vendor_api_key",
		"header_name":         "Authorization",
		"secret_value_prefix": "Bearer ",
		"ttl_seconds":         120,
	})
	grantRes, err := gw.executeCoordinatorTool(context.Background(), "proj-relay", "sess-relay-main", "tool_relay_request_grant", grantIn)
	if err != nil {
		t.Fatalf("tool_relay_request_grant failed: %v", err)
	}
	rawGrantJSON := grantRes.Content[0].Text
	if strings.Contains(rawGrantJSON, upstreamSecret) {
		t.Fatalf("tool_relay_request_grant leaked raw secret value: %s", rawGrantJSON)
	}
	var grantOut struct {
		RelayURL    string `json:"relay_url"`
		GrantID     string `json:"grant_id"`
		LeaseHeader string `json:"lease_header"`
		LeaseToken  string `json:"lease_token"`
		HeaderName  string `json:"header_name"`
		ExpiresAt   string `json:"expires_at"`
	}
	if err := json.Unmarshal([]byte(rawGrantJSON), &grantOut); err != nil {
		t.Fatal(err)
	}
	if grantOut.RelayURL != gw.relay.Endpoint() || grantOut.GrantID == "" || grantOut.LeaseToken == "" || grantOut.HeaderName != "Authorization" || grantOut.ExpiresAt == "" {
		t.Fatalf("incomplete tool_relay_request_grant output: %+v", grantOut)
	}
	if harness.requestCount() != 1 {
		t.Fatalf("expected non-allowlisted relay host to trigger 1 domain approval, got %d", harness.requestCount())
	}
	if scrubbed := gw.scrubber.ScrubString(grantOut.LeaseToken); scrubbed != "[REDACTED]" {
		t.Fatalf("expected grant lease_token registered in scrubber, got %q", scrubbed)
	}

	tr := &http.Transport{DisableKeepAlives: true}
	defer tr.CloseIdleConnections()
	httpClient := &http.Client{Transport: tr, Timeout: 5 * time.Second}

	doRelayCall := func(lease sandbox.RelayLease) (int, string, http.Header) {
		t.Helper()
		req, reqErr := http.NewRequestWithContext(context.Background(), http.MethodPost, lease.RelayURL+"/items", strings.NewReader(`{"x":1}`))
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		req.Header.Set(sandbox.RelayGrantHeader, lease.GrantID)
		req.Header.Set(lease.LeaseHeader, lease.LeaseSecret)
		req.Header.Set("Authorization", "Bearer spoofed-token")
		resp, doErr := httpClient.Do(req)
		if doErr != nil || resp == nil {
			t.Fatalf("relay http call: %v", doErr)
		}
		body, readErr := io.ReadAll(resp.Body)
		if closeErr := resp.Body.Close(); closeErr != nil {
			t.Fatalf("close body: %v", closeErr)
		}
		if readErr != nil {
			t.Fatal(readErr)
		}
		return resp.StatusCode, string(body), resp.Header
	}

	liveLease, err := gw.relay.IssueGrant(sandbox.RelayGrantSpec{
		SessionID:            "sess-relay-turn",
		TargetBaseURL:        upstream.URL,
		AllowedMethods:       []string{http.MethodPost},
		SecretHeaderName:     "Authorization",
		SecretValuePrefix:    "Bearer ",
		SecretKeyRef:         "vendor_api_key",
		TTL:                  time.Minute,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatalf("IssueGrant liveLease: %v", err)
	}

	status, body, hdr := doRelayCall(liveLease)
	if status != http.StatusOK {
		t.Fatalf("expected 200 OK via ToolRelay, got %d body=%s", status, body)
	}
	if gotAuth != "Bearer "+upstreamSecret {
		t.Fatalf("expected server-side injected Authorization header, got %q", gotAuth)
	}
	if gotGrantHdr != "" || gotLeaseHdr != "" {
		t.Fatalf("relay headers leaked upstream: grant=%q lease=%q", gotGrantHdr, gotLeaseHdr)
	}
	if strings.Contains(body, upstreamSecret) || strings.Contains(hdr.Get("X-Upstream-Echo"), upstreamSecret) {
		t.Fatalf("upstream secret leaked back to caller: body=%s hdr=%q", body, hdr.Get("X-Upstream-Echo"))
	}

	gw.toolExecHook = func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error) {
		return parsedCLIOutput{Text: "done"}, nil
	}
	if err := gw.executeAgentTurn(context.Background(), nil, "run-relay-1", &clefpb.SendPromptRequest{
		SessionId: "sess-relay-turn",
		ToolId:    "claude",
		Prompt:    "hello",
	}); err != nil {
		t.Fatalf("executeAgentTurn: %v", err)
	}
	if statusAfterTurn, _, _ := doRelayCall(liveLease); statusAfterTurn != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden after turn defer RevokeSession, got %d", statusAfterTurn)
	}

	delLease, err := gw.relay.IssueGrant(sandbox.RelayGrantSpec{
		SessionID:            "sess-relay-delete",
		TargetBaseURL:        upstream.URL,
		AllowedMethods:       []string{http.MethodPost},
		SecretHeaderName:     "Authorization",
		SecretValuePrefix:    "Bearer ",
		SecretKeyRef:         "vendor_api_key",
		TTL:                  time.Minute,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatalf("IssueGrant delLease: %v", err)
	}
	if statusBeforeDel, _, _ := doRelayCall(delLease); statusBeforeDel != http.StatusOK {
		t.Fatalf("expected 200 before opSessionSetArchived, got %d", statusBeforeDel)
	}
	delPayload, err := proto.Marshal(&clefpb.SetSessionArchivedRequest{SessionId: "sess-relay-delete", Archived: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := gw.opSessionSetArchived(context.Background(), nil, &clefpb.RpcRequest{
		ReqId:   "del-relay-1",
		Op:      clefpb.ClefOp_CLEF_OP_SESSION_SET_ARCHIVED,
		Payload: delPayload,
	}); err != nil {
		t.Fatalf("opSessionSetArchived: %v", err)
	}
	if statusAfterDel, _, _ := doRelayCall(delLease); statusAfterDel != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden after opSessionSetArchived RevokeSession, got %d", statusAfterDel)
	}
}

func TestOptionalProfileImageDoesNotInterruptAntigravity(t *testing.T) {
	g := &Gateway{sessionActivity: make(map[string]sessionActivity), sessionsMeta: map[string]*clefpb.Session{
		"thread": {ToolId: "agy", ProjectId: "local"},
		"other":  {ToolId: "codex"},
	}}
	finishOther := g.beginSessionRun("other", "a")
	defer finishOther()
	if g.activeRuntime("agy", "") {
		t.Fatal("idle runtime matched")
	}
	finish := g.beginSessionRun("thread", "b")
	if !g.activeRuntime("agy", "") || !g.activeRuntime("agy", "local") || g.activeRuntime("agy", "unrelated") {
		t.Fatal("incorrect runtime scope")
	}
	if !g.shouldSuppressOptionalDomainPrompt("lh3.googleusercontent.com", "local") || g.shouldSuppressOptionalDomainPrompt("files.openai.com", "local") {
		t.Fatal("a background domain must match the runtime of the active project")
	}
	finish()
	if g.activeRuntime("agy", "") {
		t.Fatal("stale runtime matched")
	}
}

type residentCodexTestAdapter struct {
	*stubCodexStreamAdapter
	resident bool
}

func (r *residentCodexTestAdapter) HasResidentWorker(toolID string) bool {
	return r.resident && strings.EqualFold(strings.TrimSpace(toolID), "codex")
}

func TestCodexFileServiceUsesNetworkApproval(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if err := gw.Close(); err != nil {
			t.Error(err)
		}
	}()
	worker := &residentCodexTestAdapter{stubCodexStreamAdapter: newStubCodexStreamAdapter()}
	installTestAdapter(t, gw, worker)
	const project = "files-project"
	gw.stateMu.Lock()
	gw.sessionsMeta["files"] = &clefpb.Session{Id: "files", ToolId: "codex", ProjectId: project}
	gw.stateMu.Unlock()
	h := startSecurityApprovalHarness(t, gw, clefpb.GrantScope_GRANT_SCOPE_DENY)
	defer h.close()
	check := func(host, projectID string, want sandbox.GrantScope, count int) {
		t.Helper()
		got, err := gw.handleDomainElevation(t.Context(), host, projectID)
		if err != nil || got != want || h.requestCount() != count {
			t.Fatalf("%s: scope %v, approval count %d, error %v", host, got, h.requestCount(), err)
		}
	}
	finish := gw.beginSessionRun("files", "active")
	check("FILES.OPENAI.COM.", project, sandbox.ScopeDeny, 1)
	finish()
	worker.resident = true
	h.setScope(clefpb.GrantScope_GRANT_SCOPE_ONCE)
	check("files.openai.com", project, sandbox.ScopeOnce, 2)
	h.setScope(clefpb.GrantScope_GRANT_SCOPE_PROJECT)
	check("files.openai.com", project, sandbox.ScopeOnce, 3)
	h.setScope(clefpb.GrantScope_GRANT_SCOPE_DENY)
	check("files.openai.com", project, sandbox.ScopeOnce, 3)
	check("files.openai.com", "other", sandbox.ScopeDeny, 4)
	check("files.openai.com.example.org", project, sandbox.ScopeDeny, 5)
	check("sdmntprwestus2.oaiusercontent.com", project, sandbox.ScopeDeny, 5)
}

func TestUnboundFileServiceApprovalIsOnceOnly(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if err := gw.Close(); err != nil {
			t.Error(err)
		}
	}()
	h := startSecurityApprovalHarness(t, gw, clefpb.GrantScope_GRANT_SCOPE_ONCE)
	defer h.close()
	for range 2 {
		scope, err := gw.handleDomainElevation(t.Context(), "files.openai.com", "")
		if err != nil || scope != sandbox.ScopeOnce {
			t.Fatalf("scope %v error %v", scope, err)
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.requests) != 2 || h.requests[0].AllowRememberForProject || h.requests[1].AllowRememberForProject {
		t.Fatal("a shared proxy without a project offered persistent access")
	}
}

func TestCodexBackgroundAssetDomainDoesNotInterruptActiveOrResidentCodex(t *testing.T) {
	for _, host := range []string{"sdmntpreastus3.oaiusercontent.com", "SDMNTPRWESTUS2.OAIUSERCONTENT.COM."} {
		t.Run(host, func(t *testing.T) { checkCodexAssetApproval(t, host) })
	}
}

func checkCodexAssetApproval(t *testing.T, host string) {
	t.Helper()
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()
	residentStub := &residentCodexTestAdapter{stubCodexStreamAdapter: newStubCodexStreamAdapter()}
	installTestAdapter(t, gw, residentStub)

	harness := startSecurityApprovalHarness(t, gw, clefpb.GrantScope_GRANT_SCOPE_ONCE)
	defer harness.close()

	scopeIdle, err := gw.handleDomainElevation(t.Context(), host, "proj-codex")
	if err != nil || scopeIdle != sandbox.ScopeOnce || harness.requestCount() != 1 {
		t.Fatalf("expected escalation when Codex is neither active nor resident: scope=%v err=%v count=%d", scopeIdle, err, harness.requestCount())
	}

	gw.stateMu.Lock()
	gw.sessionsMeta["sess-codex"] = &clefpb.Session{Id: "sess-codex", ToolId: "codex", ProjectId: "proj-codex"}
	gw.stateMu.Unlock()

	finishActive := gw.beginSessionRun("sess-codex", "run-codex-1")
	scopeActive, err := gw.handleDomainElevation(t.Context(), host, "proj-codex")
	finishActive()
	if err != nil || scopeActive != sandbox.ScopeDeny || harness.requestCount() != 1 {
		t.Fatalf("expected silent deny during active Codex turn: scope=%v err=%v count=%d", scopeActive, err, harness.requestCount())
	}

	residentStub.resident = true
	scopeResident, err := gw.handleDomainElevation(t.Context(), host, "proj-codex")
	if err != nil || scopeResident != sandbox.ScopeDeny || harness.requestCount() != 1 {
		t.Fatalf("expected silent deny while idle resident Codex worker lives: scope=%v err=%v count=%d", scopeResident, err, harness.requestCount())
	}
	if gotReceipts := len(gw.guardian.ListReceipts(10, "")); gotReceipts != 1 {
		t.Fatalf("expected suppressed background checks not to spam audit receipts, got %d", gotReceipts)
	}

	if gw.shouldSuppressOptionalDomainPrompt("files.openai.com.example.org", "") || gw.shouldSuppressOptionalDomainPrompt("lh3.googleusercontent.com", "") {
		t.Fatal("resident Codex cannot suppress other network approval requests")
	}
	residentStub.resident = false
	harness.setScope(clefpb.GrantScope_GRANT_SCOPE_PROJECT)
	scopeRemember, err := gw.handleDomainElevation(t.Context(), host, "proj-codex")
	if err != nil || scopeRemember != sandbox.ScopeOnce || harness.requestCount() != 2 {
		t.Fatalf("expected explicit project remember to succeed: scope=%v err=%v count=%d", scopeRemember, err, harness.requestCount())
	}
	residentStub.resident = true
	scopeTrusted, err := gw.handleDomainElevation(t.Context(), host, "proj-codex")
	if err != nil || scopeTrusted != sandbox.ScopeOnce || harness.requestCount() != 2 {
		t.Fatalf("expected explicitly remembered domain to remain allowed without re-prompting: scope=%v err=%v count=%d", scopeTrusted, err, harness.requestCount())
	}
}

func TestConcurrentDomainElevationSerializesAndReusesRememberedGrant(t *testing.T) {
	gw := openStageATestGateway(t, t.TempDir(), t.TempDir())
	defer func() {
		if err := gw.Close(); err != nil {
			t.Errorf("close gateway: %v", err)
		}
	}()
	harness := startSecurityApprovalHarness(t, gw, clefpb.GrantScope_GRANT_SCOPE_PROJECT)
	defer harness.close()

	const workers = 6
	var wg sync.WaitGroup
	scopes := make([]sandbox.GrantScope, workers)
	errs := make([]error, workers)
	for idx := range workers {
		wg.Go(func() {
			scopes[idx], errs[idx] = gw.handleDomainElevation(t.Context(), "api.concurrent-elevation.example", "proj-c1")
		})
	}
	wg.Wait()

	for idx := range workers {
		if errs[idx] != nil || scopes[idx] != sandbox.ScopeOnce {
			t.Fatalf("worker %d unexpected result: scope=%v err=%v", idx, scopes[idx], errs[idx])
		}
	}
	if got := harness.requestCount(); got != 1 {
		t.Fatalf("expected 1 serialized human prompt across %d concurrent requests, got %d", workers, got)
	}
}

func evaluateFixtureAction(b *structuredStreamBridge, p adapters.ApprovalPrompt) (string, bool) {
	return b.evaluateRuntimeAction(p, b.assessApproval(p))
}
