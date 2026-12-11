package clef

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.uber.org/goleak"
	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

func TestClefGatewayUnixSocketProtobufAndReverseApproval(t *testing.T) {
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
	sessStore, err := sessionlog.Open(solirHome)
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
	eb := bus.NewEventBus(64)

	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Auth:      authMgr,
		Trust:     trust,
		Bus:       eb,
		Sessions:  sessStore,
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()
	gw.Scrubber().SetSecrets([]string{"sk-live-secret-99999"})

	// Pair over real Unix Domain Socket
	sockDir, err := os.MkdirTemp("/tmp", "clef-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(sockDir) }()
	sockPath := filepath.Join(sockDir, "c.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()

	devPub, devPriv, _ := ed25519.GenerateKey(rand.Reader)
	devPubHex := hex.EncodeToString(devPub)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		conn, aErr := ln.Accept()
		if aErr != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_ = gw.ServeStream(ctx, conn, PeerContext{
			Principal:       auth.Principal{Kind: "local", Name: "Test Mac"},
			DevicePubKeyHex: devPubHex,
			Transport:       "unix-socket",
		})
	}()

	clientConn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		cancel()
		_ = clientConn.Close()
		<-serveDone
	}()

	// 1. Call SESSION_BOOTSTRAP over Clef Protobuf frames
	sendRPC := func(reqID string, op clefpb.ClefOp, msg proto.Message) *clefpb.RpcResponse {
		var payload []byte
		if msg != nil {
			payload, _ = proto.Marshal(msg)
		}
		raw, _ := proto.Marshal(&clefpb.RpcRequest{ReqId: reqID, Op: op, Payload: payload})
		if err := bus.EncodeFrame(clientConn, bus.FrameKindRPCReq, raw); err != nil {
			t.Fatalf("EncodeFrame: %v", err)
		}
		for {
			kind, body, err := bus.DecodeFrame(clientConn)
			if err != nil {
				t.Fatalf("DecodeFrame: %v", err)
			}
			if kind == bus.FrameKindRPCRes {
				var res clefpb.RpcResponse
				if err := proto.Unmarshal(body, &res); err != nil {
					t.Fatal(err)
				}
				if res.GetReqId() == reqID {
					return &res
				}
			}
		}
	}

	bootRes := sendRPC("r-boot", clefpb.ClefOp_CLEF_OP_SESSION_BOOTSTRAP, &clefpb.BootstrapRequest{})
	if !bootRes.GetOk() {
		t.Fatalf("bootstrap failed: %+v", bootRes.GetError())
	}
	var boot clefpb.BootstrapResponse
	if err := proto.Unmarshal(bootRes.GetPayload(), &boot); err != nil {
		t.Fatal(err)
	}
	if boot.GetDaemonPublicKeyHex() != trust.DaemonPublicKeyHex() {
		t.Fatalf("daemon public key mismatch")
	}

	// 2. Protected path grant (~/.ssh) must be rejected by sandbox policy with PERMISSION_DENIED
	denyRes := sendRPC("r-ssh", clefpb.ClefOp_CLEF_OP_SANDBOX_GRANT_PATH, &clefpb.GrantPathRequest{
		Path: filepath.Join(userHome, ".ssh"), Access: clefpb.PathAccessMode_PATH_ACCESS_MODE_READ_ONLY, Scope: clefpb.GrantScope_GRANT_SCOPE_PROJECT,
	})
	if denyRes.GetOk() {
		t.Fatalf("expected ~/.ssh path grant to be rejected")
	}
	if denyRes.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
		denyRes.GetError().GetReason() != "PROTECTED_PATH_DENIED" ||
		denyRes.GetError().GetDomain() != DomainClef ||
		denyRes.GetError().GetI18NKey() != "err.permission_denied" {
		t.Fatalf("expected PERMISSION_DENIED/PROTECTED_PATH_DENIED for ~/.ssh grant, got %+v", denyRes.GetError())
	}

	// 3. Reverse kernel -> client APPROVAL_REQUEST verified with hardware Ed25519 signature
	doneCh := make(chan string, 1)
	errCh := make(chan error, 1)
	go func() {
		apCtx, apCancel := context.WithTimeout(ctx, 5*time.Second)
		defer apCancel()
		_, stamp, apErr := gw.RequestApproval(apCtx, nil, &clefpb.ApprovalRequest{
			ApprovalId:     "ap-test-1",
			Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
			RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
			TargetResource: "deploy production with sk-live-secret-99999",
			ImpactScope:    "Production deploy",
		})
		if apErr != nil {
			errCh <- apErr
			return
		}
		doneCh <- stamp
	}()

	// Client receives reverse RPC_REQ(APPROVAL_REQUEST), signs with devPriv, sends RPC_RES
	for {
		kind, body, err := bus.DecodeFrame(clientConn)
		if err != nil {
			t.Fatalf("waiting reverse approval: %v", err)
		}
		if kind != bus.FrameKindRPCReq {
			continue
		}
		var kReq clefpb.RpcRequest
		_ = proto.Unmarshal(body, &kReq)
		if kReq.GetOp() != clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST {
			continue
		}
		var apReq clefpb.ApprovalRequest
		_ = proto.Unmarshal(kReq.GetPayload(), &apReq)
		msg := auth.ApprovalSignMessage(apReq.GetChallengeHash(), apReq.GetNonce(), "once")
		sigHex := hex.EncodeToString(ed25519.Sign(devPriv, msg))
		replyBytes, _ := proto.Marshal(&clefpb.ApprovalReply{
			ApprovalId:   apReq.GetApprovalId(),
			GrantScope:   clefpb.GrantScope_GRANT_SCOPE_ONCE,
			PublicKeyHex: devPubHex,
			SignatureHex: sigHex,
			Actor:        "macOS TouchID",
		})
		resBytes, _ := proto.Marshal(&clefpb.RpcResponse{
			ReqId:   kReq.GetReqId(),
			Ok:      true,
			Payload: replyBytes,
		})
		_ = bus.EncodeFrame(clientConn, bus.FrameKindRPCRes, resBytes)
		break
	}

	select {
	case apErr := <-errCh:
		t.Fatalf("RequestApproval failed: %v", apErr)
	case stamp := <-doneCh:
		if len(stamp) != ed25519.SignatureSize*2 {
			t.Fatalf("expected 128-char hex daemon Ed25519 stamp, got %q", stamp)
		}
	case <-time.After(4 * time.Second):
		t.Fatalf("timed out waiting for approval stamp")
	}

	// 4. Verify SecretScrubber masked secret
	if got := gw.Scrubber().ScrubString("token=sk-live-secret-99999"); strings.Contains(got, "sk-live-secret") {
		t.Fatalf("secret leaked past SecretScrubber: %q", got)
	}
}

func fuzzSecretCollidesWithFixture(trimmed, extra string) bool {
	if strings.Contains(trimmed, "\uFFFD") {
		return true
	}
	validExtra := strings.ToValidUTF8(extra, "\uFFFD")
	fixtures := []string{
		"[REDACTED]",
		"[REDACTED] " + validExtra,
		validExtra + " [REDACTED]",
		"[REDACTED]-" + validExtra,
		"before [REDACTED] after",
		"detail [REDACTED] end",
		"key-[REDACTED]-",
		"val-[REDACTED]-",
		"prefix [REDACTED] suffix",
		"key_only_[REDACTED]_label",
		"blk-fuzz-1",
		"sess-fuzz",
		"req-fuzz-err",
		"RPC_FAILED",
		DomainClef,
		"err.rpc_failed",
		clefpb.ClefOp_CLEF_OP_SESSION_SEND.String(),
		"diagnostic_value",
		"clean-value",
	}
	for _, s := range fixtures {
		if strings.Contains(s, trimmed) {
			return true
		}
	}
	return false
}

func assertFuzzScrubbedRpcError(t *testing.T, scrubber *SecretScrubber, trimmed, extra string) {
	t.Helper()
	errResp := rpcErrResp("req-fuzz-err", &clefpb.RpcError{
		Code:    clefpb.StatusCode_STATUS_CODE_INTERNAL,
		Reason:  "RPC_FAILED",
		Domain:  DomainClef,
		I18NKey: "err.rpc_failed",
		Detail:  "detail " + trimmed + " " + extra + " end",
		Metadata: map[string]string{
			"op":                             clefpb.ClefOp_CLEF_OP_SESSION_SEND.String(),
			"key-" + trimmed + "-" + extra:   "val-" + trimmed + "-" + extra,
			"diagnostic_value":               "prefix " + trimmed + " suffix",
			"key_only_" + trimmed + "_label": "clean-value",
		},
	})
	scrubbedErr := scrubber.ScrubProto(errResp)
	errWire, err := proto.Marshal(scrubbedErr)
	if err != nil {
		t.Fatalf("proto.Marshal failed on scrubbed RpcResponse: %v", err)
	}
	// Note: Do not assert raw bytes.Contains(errWire, trimmed) here because Protobuf wire
	// framing bytes (e.g. field 6 metadata tag 0x32 == '2') adjacent to arbitrary `extra`
	// (e.g. "00000") can coincide with `trimmed` ("000002") across a field boundary.
	// Unmarshal and verify every decoded string field, map key, and map value instead.
	var decodedErr clefpb.RpcResponse
	if err := proto.Unmarshal(errWire, &decodedErr); err != nil {
		t.Fatalf("proto.Unmarshal corrupted RpcResponse wire bytes: %v", err)
	}
	rpcErr := decodedErr.GetError()
	if strings.Contains(decodedErr.GetReqId(), trimmed) || strings.Contains(rpcErr.GetDetail(), trimmed) {
		t.Fatalf("secret leaked into RpcResponse/RpcError fields: req=%q detail=%q", decodedErr.GetReqId(), rpcErr.GetDetail())
	}
	for k, v := range rpcErr.GetMetadata() {
		if strings.Contains(k, trimmed) || strings.Contains(v, trimmed) {
			t.Fatalf("secret leaked into RpcError.Metadata: %q=%q", k, v)
		}
	}
	if rpcErr.GetCode() != clefpb.StatusCode_STATUS_CODE_INTERNAL ||
		rpcErr.GetReason() != "RPC_FAILED" ||
		rpcErr.GetDomain() != DomainClef ||
		rpcErr.GetI18NKey() != "err.rpc_failed" ||
		rpcErr.GetMetadata()["op"] != clefpb.ClefOp_CLEF_OP_SESSION_SEND.String() {
		t.Fatalf("non-secret RpcError fields altered: %+v", rpcErr)
	}
}

func FuzzScrubProtoRoundTrip(f *testing.F) {
	f.Add("sk-ant-api03-very-long-secret-token-987654321", "output with secret inside")
	f.Add("short6", "prefix short6 suffix")
	f.Add("exact10len", "contains exact10len twice exact10len")
	f.Add("utf8-sec-\u00e9\u00f1-12345", "log contains utf8-sec-\u00e9\u00f1-12345 end")
	f.Add("000002", "00000")

	f.Fuzz(func(t *testing.T, secret, extra string) {
		trimmed := strings.TrimSpace(secret)
		if len(trimmed) < 6 || fuzzSecretCollidesWithFixture(trimmed, extra) {
			return
		}
		scrubber := NewSecretScrubber()
		scrubber.SetSecrets([]string{trimmed})

		orig := &clefpb.StreamBlock{
			Id:        "blk-fuzz-1",
			SessionId: "sess-fuzz",
			ToolId:    "claude",
			Content:   "before " + trimmed + " " + extra + " " + trimmed + " after",
		}
		scrubbed := scrubber.ScrubProto(orig)
		wire, err := proto.Marshal(scrubbed)
		if err != nil {
			t.Fatalf("proto.Marshal failed after ScrubProto: %v", err)
		}
		var decoded clefpb.StreamBlock
		if err := proto.Unmarshal(wire, &decoded); err != nil {
			t.Fatalf("proto.Unmarshal corrupted wire bytes after ScrubProto (secret len=%d): %v", len(trimmed), err)
		}
		if strings.Contains(decoded.GetContent(), trimmed) {
			t.Fatalf("secret leaked into decoded Protobuf content: %q", decoded.GetContent())
		}
		if decoded.GetId() != "blk-fuzz-1" || decoded.GetSessionId() != "sess-fuzz" {
			t.Fatalf("non-secret fields altered: id=%q sess=%q", decoded.GetId(), decoded.GetSessionId())
		}

		assertFuzzScrubbedRpcError(t, scrubber, trimmed, extra)
	})
}

func TestGatewayScrubsSecretsInRpcErrorDetailAndMetadataOverServeStream(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Bus:       bus.NewEventBus(16),
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

	const secret = "sk-live-secret-err-88888"
	gw.ApplyHostSecrets(map[string]string{"API_KEY": secret}, nil)

	// Override SESSION_STOP in this test gateway with a handler returning a structured error
	// whose Detail, Metadata key, and Metadata value all contain the active secret.
	gw.handlers[clefpb.ClefOp_CLEF_OP_SESSION_STOP] = func(_ context.Context, _ *peerConn, _ *clefpb.RpcRequest) (proto.Message, error) {
		return nil, &RemoteRPCError{
			Code:    clefpb.StatusCode_STATUS_CODE_INTERNAL,
			Reason:  "UPSTREAM_ERROR",
			Domain:  DomainClef,
			I18NKey: "err.rpc_failed",
			Detail:  "failed with token=" + secret + " in detail",
			Metadata: map[string]string{
				"hdr-" + secret + "-key": "bearer " + secret,
				"safe_key":               "safe_val",
			},
		}
	}

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{
			Principal: auth.Principal{Kind: "local", Name: "Local Host"},
			Transport: "unix-socket",
		})
	}()
	defer func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	}()

	callAndDecode := func(reqID string, op clefpb.ClefOp, msg proto.Message) ([]byte, *clefpb.RpcResponse) {
		var payload []byte
		if msg != nil {
			var mErr error
			payload, mErr = proto.Marshal(msg)
			if mErr != nil {
				t.Fatal(mErr)
			}
		}
		raw, mErr := proto.Marshal(&clefpb.RpcRequest{ReqId: reqID, Op: op, Payload: payload})
		if mErr != nil {
			t.Fatal(mErr)
		}
		if err := bus.EncodeFrame(clientPipe, bus.FrameKindRPCReq, raw); err != nil {
			t.Fatalf("EncodeFrame: %v", err)
		}
		kind, body, err := bus.DecodeFrame(clientPipe)
		if err != nil || kind != bus.FrameKindRPCRes {
			t.Fatalf("DecodeFrame: kind=%v err=%v", kind, err)
		}
		var res clefpb.RpcResponse
		if err := proto.Unmarshal(body, &res); err != nil {
			t.Fatal(err)
		}
		return body, &res
	}

	// Case 1: Regular handler error (SESSION_FORK with secret in session ID -> NOT_FOUND Detail)
	forkWire, forkRes := callAndDecode("req-fork-secret", clefpb.ClefOp_CLEF_OP_SESSION_FORK, &clefpb.ForkSessionRequest{
		SessionId: "sess-" + secret,
	})
	if bytes.Contains(forkWire, []byte(secret)) {
		t.Fatalf("secret leaked in raw wire bytes on SESSION_FORK error")
	}
	if forkRes.GetOk() || forkRes.GetError().GetCode() != clefpb.StatusCode_STATUS_CODE_NOT_FOUND {
		t.Fatalf("expected NOT_FOUND RpcError, got %+v", forkRes)
	}
	if !strings.Contains(forkRes.GetError().GetDetail(), "[REDACTED]") || strings.Contains(forkRes.GetError().GetDetail(), secret) {
		t.Fatalf("expected scrubbed detail on SESSION_FORK error, got %q", forkRes.GetError().GetDetail())
	}

	// Case 2: Structured error with secret in Detail, Metadata key, AND Metadata value
	metaWire, metaRes := callAndDecode("req-meta-secret", clefpb.ClefOp_CLEF_OP_SESSION_STOP, nil)
	if bytes.Contains(metaWire, []byte(secret)) {
		t.Fatalf("secret leaked in raw wire bytes on RpcError Metadata/Detail")
	}
	rpcErr := metaRes.GetError()
	if metaRes.GetOk() || rpcErr == nil {
		t.Fatalf("expected error response, got %+v", metaRes)
	}
	if !strings.Contains(rpcErr.GetDetail(), "[REDACTED]") || strings.Contains(rpcErr.GetDetail(), secret) {
		t.Fatalf("expected scrubbed Detail, got %q", rpcErr.GetDetail())
	}
	meta := rpcErr.GetMetadata()
	if got := meta["hdr-[REDACTED]-key"]; got != "bearer [REDACTED]" {
		t.Fatalf("expected scrubbed metadata key & value, got map=%v", meta)
	}
	if got := meta["safe_key"]; got != "safe_val" {
		t.Fatalf("expected non-secret metadata preserved, got %q", got)
	}
	if got := meta["op"]; got != clefpb.ClefOp_CLEF_OP_SESSION_STOP.String() {
		t.Fatalf("expected op metadata preserved, got %q", got)
	}
	for k, v := range meta {
		if strings.Contains(k, secret) || strings.Contains(v, secret) {
			t.Fatalf("secret leaked into decoded metadata entry %q=%q", k, v)
		}
	}
}

func TestGatewayReverseRPCErrorPreservesStructuredMetadata(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatal(err)
	}
	gw, err := NewGateway(GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Trust:     trust,
		Bus:       bus.NewEventBus(16),
		Policy:    policy,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gw.Close() }()

	serverPipe, clientPipe := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = gw.ServeStream(ctx, serverPipe, PeerContext{
			Principal: auth.Principal{Kind: "local", Name: "Test Mac"},
			Transport: "unix-socket",
		})
	}()
	defer func() {
		cancel()
		_ = clientPipe.Close()
		_ = serverPipe.Close()
		<-serveDone
	}()

	// Synchronize peer registration via a heartbeat round-trip.
	if err := bus.EncodeFrame(clientPipe, bus.FrameKindHeartbeat, nil); err != nil {
		t.Fatal(err)
	}
	if kind, _, err := bus.DecodeFrame(clientPipe); err != nil || kind != bus.FrameKindHeartbeat {
		t.Fatalf("expected heartbeat ack, got kind=%v err=%v", kind, err)
	}

	errCh := make(chan error, 1)
	go func() {
		apCtx, apCancel := context.WithTimeout(ctx, 5*time.Second)
		defer apCancel()
		_, _, apErr := gw.RequestApproval(apCtx, nil, &clefpb.ApprovalRequest{
			ApprovalId:     "ap-decline-1",
			Kind:           clefpb.ApprovalKind_APPROVAL_KIND_RUN_ACTION,
			RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_HIGH,
			TargetResource: "git push origin main",
			ImpactScope:    "Push branch",
		})
		errCh <- apErr
	}()

	// Client replies with TS-aligned TRUST_DECLINED Option C RpcError.
	for {
		kind, body, err := bus.DecodeFrame(clientPipe)
		if err != nil {
			t.Fatalf("waiting reverse approval request: %v", err)
		}
		if kind != bus.FrameKindRPCReq {
			continue
		}
		var kReq clefpb.RpcRequest
		if err := proto.Unmarshal(body, &kReq); err != nil {
			t.Fatal(err)
		}
		if kReq.GetOp() != clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST {
			continue
		}
		resBytes, err := proto.Marshal(&clefpb.RpcResponse{
			ReqId: kReq.GetReqId(),
			Ok:    false,
			Error: &clefpb.RpcError{
				Code:         clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED,
				Reason:       "TRUST_DECLINED",
				Domain:       DomainClef,
				I18NKey:      "err.trust_declined",
				Detail:       "owner declined approval prompt",
				Metadata:     map[string]string{"surface": "macos"},
				RetryAfterMs: 1500,
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := bus.EncodeFrame(clientPipe, bus.FrameKindRPCRes, resBytes); err != nil {
			t.Fatal(err)
		}
		break
	}

	var apErr error
	select {
	case apErr = <-errCh:
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for RequestApproval decline error")
	}
	if apErr == nil {
		t.Fatal("expected structured reverse RPC error, got nil")
	}
	var remoteErr *RemoteRPCError
	if !errors.As(apErr, &remoteErr) {
		t.Fatalf("expected *RemoteRPCError, got %T: %v", apErr, apErr)
	}
	if remoteErr.Code != clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED ||
		remoteErr.Reason != "TRUST_DECLINED" ||
		remoteErr.Domain != DomainClef ||
		remoteErr.I18NKey != "err.trust_declined" ||
		remoteErr.Detail != "owner declined approval prompt" ||
		remoteErr.Metadata["surface"] != "macos" ||
		remoteErr.RetryAfterMs != 1500 {
		t.Fatalf("reverse RPC error metadata lost: %+v", remoteErr)
	}
	errText := remoteErr.Error()
	if !strings.Contains(errText, "STATUS_CODE_PERMISSION_DENIED") ||
		!strings.Contains(errText, "TRUST_DECLINED") ||
		!strings.Contains(errText, "owner declined approval prompt") {
		t.Fatalf("expected RemoteRPCError.Error() to include code, reason, and detail, got %q", errText)
	}
}
