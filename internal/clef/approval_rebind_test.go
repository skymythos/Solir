package clef

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"errors"
	"net"
	"testing"
	"testing/synctest"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
)

func approvalDesktop(t *testing.T) (PeerContext, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return PeerContext{
		Principal:       auth.Principal{Kind: "local", Name: "Desktop Host"},
		Transport:       "unix-socket",
		DevicePubKeyHex: hex.EncodeToString(pub),
	}, priv
}

func approvalGateway(t *testing.T) *Gateway {
	t.Helper()
	trust, err := auth.OpenTrustAuthority(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &Gateway{
		cfg:       GatewayConfig{Trust: trust},
		approvals: make(map[string]*clefpb.ApprovalRecord),
	}
}

func approvalHello(t *testing.T, conn net.Conn, key string, topic clefpb.SyncTopic) {
	t.Helper()
	body, err := proto.Marshal(&clefpb.SyncHello{
		ClientPlatform:     "stave",
		DevicePublicKeyHex: key,
		Cursors:            []*clefpb.SyncCursor{{Topic: topic}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn, bus.FrameKindSyncHello, body); err != nil {
		t.Fatal(err)
	}
	synctest.Wait()
}

func beginDesktopApproval(ctx context.Context, g *Gateway, conn *peerConn, id string) <-chan approvalWaitResult {
	result := make(chan approvalWaitResult, 1)
	go func() {
		reply, stamp, err := g.RequestApproval(ctx, conn, &clefpb.ApprovalRequest{
			ApprovalId: id, Kind: clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS,
			RiskLevel: clefpb.RiskLevel_RISK_LEVEL_CRITICAL, TargetResource: "example.test",
		})
		result <- approvalWaitResult{reply: reply, stamp: stamp, err: err}
	}()
	synctest.Wait()
	return result
}

func readDesktopApproval(t *testing.T, conn net.Conn) (string, *clefpb.ApprovalRequest) {
	t.Helper()
	kind, body, err := bus.DecodeFrame(conn)
	if err != nil || kind != bus.FrameKindRPCReq {
		t.Fatalf("approval frame %v: %v", kind, err)
	}
	var rpc clefpb.RpcRequest
	if err := proto.Unmarshal(body, &rpc); err != nil {
		t.Fatal(err)
	}
	var req clefpb.ApprovalRequest
	if err := proto.Unmarshal(rpc.GetPayload(), &req); err != nil {
		t.Fatal(err)
	}
	return rpc.GetReqId(), &req
}

func sendDesktopDecision(t *testing.T, conn net.Conn, id string, req *clefpb.ApprovalRequest, key ed25519.PrivateKey, scope clefpb.GrantScope) {
	t.Helper()
	msg := auth.ApprovalSignMessage(req.GetChallengeHash(), req.GetNonce(), projection.GrantScopeName(scope))
	payload, err := proto.Marshal(&clefpb.ApprovalReply{
		ApprovalId:   req.GetApprovalId(),
		GrantScope:   scope,
		PublicKeyHex: hex.EncodeToString(key.Public().(ed25519.PublicKey)),
		SignatureHex: hex.EncodeToString(ed25519.Sign(key, msg)),
	})
	if err != nil {
		t.Fatal(err)
	}
	body, err := proto.Marshal(&clefpb.RpcResponse{ReqId: id, Ok: true, Payload: payload})
	if err != nil {
		t.Fatal(err)
	}
	if err := bus.EncodeFrame(conn, bus.FrameKindRPCRes, body); err != nil {
		t.Fatal(err)
	}
	synctest.Wait()
}

func TestDesktopApprovalRebind(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := approvalGateway(t)
		identity, key := approvalDesktop(t)
		const sessions = clefpb.SyncTopic_SYNC_TOPIC_SESSIONS
		first, stop := startPeerPipe(t, g, identity)
		defer stop()
		approvalHello(t, first, identity.DevicePubKeyHex, sessions)
		done := beginDesktopApproval(t.Context(), g, nil, "domain")
		original, challenge := readDesktopApproval(t, first)
		stop()
		synctest.Wait()

		other, _ := approvalDesktop(t)
		remote := identity
		remote.Transport = "iroh-p2p"
		for _, peer := range []PeerContext{other, remote} {
			approvalHello(t, dialPipePeer(t, g, peer), peer.DevicePubKeyHex, sessions)
		}
		replacement := dialPipePeer(t, g, identity)
		approvalHello(t, replacement, identity.DevicePubKeyHex, clefpb.SyncTopic_SYNC_TOPIC_DIFFS)
		approvalHello(t, replacement, other.DevicePubKeyHex, sessions)
		if g.reqSeq.Load() != 1 {
			t.Fatal("an unrelated or unready stream received the challenge")
		}
		approvalHello(t, replacement, identity.DevicePubKeyHex, sessions)
		rebound, pending := readDesktopApproval(t, replacement)
		if original == rebound || !proto.Equal(challenge, pending) {
			t.Fatal("replacement must renew only the RPC route")
		}
		approvalHello(t, replacement, identity.DevicePubKeyHex, sessions)
		sendDesktopDecision(t, replacement, original, pending, key, clefpb.GrantScope_GRANT_SCOPE_ONCE)
		if g.reqSeq.Load() != 2 || g.approvalSnapshot("domain").GetStatus() != clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
			t.Fatal("duplicate hello or obsolete approval reply changed the pending decision")
		}
		sendDesktopDecision(t, replacement, rebound, pending, key, clefpb.GrantScope_GRANT_SCOPE_DENY)
		res := <-done
		if res.err != nil || res.stamp == "" || res.reply.GetGrantScope() != clefpb.GrantScope_GRANT_SCOPE_DENY {
			t.Fatalf("replacement decision failed: %v", res.err)
		}
		if g.approvalSnapshot("domain").GetServerStampHex() != res.stamp || g.approvalWaiters.Busy() {
			t.Fatal("decision did not retire the original waiter")
		}
	})
}

func TestDesktopApprovalGap(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := approvalGateway(t)
		identity, _ := approvalDesktop(t)
		first, stop := startPeerPipe(t, g, identity)
		defer stop()
		approvalHello(t, first, identity.DevicePubKeyHex, clefpb.SyncTopic_SYNC_TOPIC_SESSIONS)
		stale := g.anyActivePeer()
		stop()
		ctx, cancel := context.WithCancel(t.Context())
		done := beginDesktopApproval(ctx, g, nil, "cancel")
		cancel()
		if res := <-done; !errors.Is(res.err, context.Canceled) {
			t.Fatalf("missing cancellation: %v", res.err)
		}
		expired := beginDesktopApproval(t.Context(), g, stale, "expire")
		if res := <-expired; !errors.Is(res.err, context.DeadlineExceeded) {
			t.Fatalf("missing original deadline: %v", res.err)
		}
		pending := beginDesktopApproval(t.Context(), g, nil, "pending")
		next := dialPipePeer(t, g, identity)
		approvalHello(t, next, identity.DevicePubKeyHex, clefpb.SyncTopic_SYNC_TOPIC_SESSIONS)
		id, req := readDesktopApproval(t, next)
		if req.GetApprovalId() != "pending" || g.reqSeq.Load() != 1 {
			t.Fatal("expired or cancelled request was replayed")
		}
		other, key := approvalDesktop(t)
		if err := g.cfg.Trust.RegisterTrustedDeviceKey(other.DevicePubKeyHex, "other"); err != nil {
			t.Fatal(err)
		}
		sendDesktopDecision(t, next, id, req, key, clefpb.GrantScope_GRANT_SCOPE_ONCE)
		if res := <-pending; res.err == nil || res.stamp != "" {
			t.Fatal("accepted a signature from a different trusted device")
		}
	})
}

func TestDesktopApprovalInterruptedWrite(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := approvalGateway(t)
		identity, key := approvalDesktop(t)
		first, stop := startPeerPipe(t, g, identity)
		defer stop()
		approvalHello(t, first, identity.DevicePubKeyHex, clefpb.SyncTopic_SYNC_TOPIC_SESSIONS)
		old := g.anyActivePeer()
		done := beginDesktopApproval(t.Context(), g, old, "blocked")
		if g.reqSeq.Load() != 1 {
			t.Fatal("expected one outstanding write")
		}
		stop()
		synctest.Wait()
		if old.replies.Pending() {
			t.Fatal("detached route retained a response channel")
		}
		next := dialPipePeer(t, g, identity)
		approvalHello(t, next, identity.DevicePubKeyHex, clefpb.SyncTopic_SYNC_TOPIC_SESSIONS)
		id, req := readDesktopApproval(t, next)
		sendDesktopDecision(t, next, id, req, key, clefpb.GrantScope_GRANT_SCOPE_ONCE)
		if res := <-done; res.err != nil || res.stamp == "" || g.reqSeq.Load() != 2 {
			t.Fatalf("interrupted write was not recovered exactly once: %v", res.err)
		}
	})
}
