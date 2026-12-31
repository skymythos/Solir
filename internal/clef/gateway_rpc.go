package clef

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/rejoin"
)

type opHandler func(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error)

type PeerContext = rejoin.PeerContext
type approvalRoute = rejoin.Route[peerConn]

type peerConn struct {
	peer         PeerContext
	disconnected chan struct{}

	writer           io.Writer
	writeMu          sync.Mutex
	replies          rejoin.Replies
	viewerReceipts   map[string]viewerReceipt
	cancelledQueries []string
}

func (c *peerConn) sendFrame(kind bus.FrameKind, payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return bus.EncodeFrame(c.writer, kind, payload)
}

func (c *peerConn) sendProto(kind bus.FrameKind, msg proto.Message) error {
	raw, err := proto.Marshal(msg)
	if err != nil {
		return err
	}
	return c.sendFrame(kind, raw)
}

// ServeStream runs the full-duplex Clef binary frame loop on any native io.ReadWriter (UDS, Named Pipe, Iroh).
func (g *Gateway) ServeStream(ctx context.Context, rw io.ReadWriter, peer PeerContext) error {
	if peer.DevicePubKeyHex != "" && g.cfg.Trust != nil {
		if err := g.cfg.Trust.RegisterTrustedDeviceKey(peer.DevicePubKeyHex, peer.Principal.Name); err != nil {
			slog.Debug("clef peer key registration skipped", "err", err)
		}
	}
	conn := &peerConn{
		peer:   peer,
		writer: rw,
	}
	conn.disconnected = make(chan struct{})
	g.peers.Add(conn)

	subCtx, cancelSub := context.WithCancel(ctx)
	var wg sync.WaitGroup
	defer wg.Wait()
	defer func() {
		g.peers.Remove(conn)
		if conn.replies.Pending() {
			slog.Debug("clef peer detached with pending reverse RPC")
		}
		close(conn.disconnected)
		g.dropPeerRepairs(conn)
	}()
	defer cancelSub()

	wg.Go(func() {
		g.forwardBusEvents(subCtx, conn)
	})

	const maxConcurrentHandlers = 32
	sem := make(chan struct{}, maxConcurrentHandlers)

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		kind, payload, err := bus.DecodeFrame(rw)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		g.dispatchInboundFrame(subCtx, conn, kind, payload, &wg, sem)
	}
}

func (g *Gateway) dispatchInboundFrame(
	ctx context.Context,
	conn *peerConn,
	kind bus.FrameKind,
	payload []byte,
	wg *sync.WaitGroup,
	sem chan struct{},
) {
	switch kind {
	case bus.FrameKindHeartbeat:
		g.trySendFrame(conn, bus.FrameKindHeartbeat, nil)
	case bus.FrameKindRPCReq:
		var req clefpb.RpcRequest
		if err := proto.Unmarshal(payload, &req); err != nil {
			return
		}
		if !g.asyncWG.SpawnBounded(ctx, wg, sem, func() { g.handleClientRPC(ctx, conn, &req) }) {
			g.sendRPCError(conn, req.GetReqId(), newRpcError(clefpb.StatusCode_STATUS_CODE_UNAVAILABLE, "RUNTIME_DRAINING", "err.unavailable", errRuntimeDraining.Error(), opMetadata(req.GetOp())))
		}
	case bus.FrameKindRPCRes:
		var res clefpb.RpcResponse
		if err := proto.Unmarshal(payload, &res); err != nil {
			return
		}
		conn.replies.Deliver(conn.disconnected, &res)
	case bus.FrameKindSyncHello:
		var hello clefpb.SyncHello
		if err := proto.Unmarshal(payload, &hello); err != nil {
			return
		}
		g.asyncWG.SpawnBounded(ctx, wg, sem, func() {
			g.handleSyncHello(conn, &hello)
			g.peers.Ready(conn, conn.peer, &hello)
		})
	case bus.FrameKindPTYChunk:
		if !g.asyncWG.Begin() {
			return
		}
		defer g.asyncWG.End()
		g.handleInboundPTYChunk(conn, payload)
	}
}

func (g *Gateway) trySendFrame(conn *peerConn, kind bus.FrameKind, payload []byte) {
	if err := conn.sendFrame(kind, payload); err != nil {
		slog.Debug("clef send frame failed", "kind", kind, "err", err)
	}
}

func (g *Gateway) trySendProto(conn *peerConn, kind bus.FrameKind, msg proto.Message) {
	if err := conn.sendProto(kind, msg); err != nil {
		slog.Debug("clef send proto failed", "kind", kind, "err", err)
	}
}

func (g *Gateway) sendRPCError(conn *peerConn, reqID string, rpcErr *clefpb.RpcError) {
	scrubbed := g.scrubber.ScrubProto(rpcErrResp(reqID, rpcErr))
	g.trySendProto(conn, bus.FrameKindRPCRes, scrubbed)
}

func responseCacheKey(peer PeerContext, req *clefpb.RpcRequest) string {
	key := strings.TrimSpace(req.GetIdempotencyKey())
	if key == "" {
		return ""
	}
	return fmt.Sprintf("%q/%q/%q/%d/%x/%q", peer.Transport, peer.Principal.DeviceID, peer.DevicePubKeyHex, req.GetOp(), sha256.Sum256(req.GetPayload()), key)
}

func (g *Gateway) handleClientRPC(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) {
	if code, reason, i18nKey, allowed := AuthorizeOp(conn.peer, req.GetOp()); !allowed {
		g.sendRPCError(conn, req.GetReqId(), newRpcError(code, reason, i18nKey, req.GetOp().String(), opMetadata(req.GetOp())))
		return
	}
	if !threadOperationEnabled(conn.peer, req.GetOp()) {
		g.sendRPCError(conn, req.GetReqId(), newRpcError(clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, "WORKSPACE_PROTECTED", "err.unsupported_op", req.GetOp().String(), opMetadata(req.GetOp())))
		return
	}
	cacheKey := responseCacheKey(conn.peer, req)
	if cached, ok := g.idem.get(cacheKey); ok {
		g.trySendProto(conn, bus.FrameKindRPCRes, &clefpb.RpcResponse{
			ReqId:   req.GetReqId(),
			Ok:      true,
			Payload: cached,
		})
		return
	}
	handler, ok := g.handlers[req.GetOp()]
	if !ok {
		g.sendRPCError(conn, req.GetReqId(), newRpcError(
			clefpb.StatusCode_STATUS_CODE_UNIMPLEMENTED,
			"UNSUPPORTED_OP",
			"err.unsupported_op",
			req.GetOp().String(),
			opMetadata(req.GetOp()),
		))
		return
	}
	msg, err := handler(ctx, conn, req)
	if err != nil {
		g.sendRPCError(conn, req.GetReqId(), classifyHandlerError(req.GetOp(), err))
		return
	}
	var outBytes []byte
	if msg != nil {
		scrubbed := g.scrubber.ScrubProto(msg)
		outBytes, err = proto.Marshal(scrubbed)
		if err != nil {
			g.sendRPCError(conn, req.GetReqId(), newRpcError(
				clefpb.StatusCode_STATUS_CODE_INTERNAL,
				"ENCODE_ERROR",
				"err.encode",
				err.Error(),
				opMetadata(req.GetOp()),
			))
			return
		}
	}
	if receipt, ok := msg.(*clefpb.SendPromptResponse); !ok || receipt.GetRun() == nil || g.sshHostForSession(receipt.GetRun().GetSessionId()) != "" {
		g.idem.put(cacheKey, outBytes)
	}
	g.trySendProto(conn, bus.FrameKindRPCRes, &clefpb.RpcResponse{
		ReqId:   req.GetReqId(),
		Ok:      true,
		Payload: outBytes,
	})
}

func (g *Gateway) RequestUserInput(
	ctx context.Context,
	conn *peerConn,
	req *clefpb.UserInputRequest,
) (*clefpb.UserInputReply, error) {
	if conn == nil {
		conn = g.anyActivePeer()
	}
	if conn == nil {
		return nil, errors.New("no active client connected to answer user input request")
	}
	replyBytes, err := g.callClient(ctx, conn, clefpb.ClefOp_CLEF_OP_USER_INPUT_REQUEST, req)
	if err != nil {
		return nil, err
	}
	var reply clefpb.UserInputReply
	if err := proto.Unmarshal(replyBytes, &reply); err != nil {
		return nil, fmt.Errorf("invalid user input reply: %w", err)
	}
	return &reply, nil
}

func (g *Gateway) callClient(ctx context.Context, conn *peerConn, op clefpb.ClefOp, reqMsg proto.Message) ([]byte, error) {
	var lost <-chan struct{}
	if op == clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST && conn.peer.IsDesktop() {
		lost = conn.disconnected
	}
	res, err := conn.replies.Call(ctx, lost, &g.reqSeq, op, reqMsg, func(req *clefpb.RpcRequest) error { return conn.sendProto(bus.FrameKindRPCReq, req) })
	if err != nil {
		return nil, err
	}
	if !res.GetOk() {
		return nil, newRemoteRPCError(res.GetError())
	}
	return res.GetPayload(), nil
}

func (g *Gateway) anyActivePeer() *peerConn { return g.peers.Any() }

func rpcErrResp(reqID string, rpcErr *clefpb.RpcError) *clefpb.RpcResponse {
	return &clefpb.RpcResponse{
		ReqId: reqID,
		Ok:    false,
		Error: rpcErr,
	}
}

func AuthorizeOp(peer PeerContext, op clefpb.ClefOp) (code clefpb.StatusCode, reason, i18nKey string, allowed bool) {
	tier, ok := rejoin.RequiredTrust(op)
	if !ok {
		return clefpb.StatusCode_STATUS_CODE_UNIMPLEMENTED, "UNSUPPORTED_OP", "err.unsupported_op", false
	}
	switch tier {
	case rejoin.TrustPairedDevice:
		if isLocalIPCTransport(peer.Transport) {
			return clefpb.StatusCode_STATUS_CODE_OK, "", "", true
		}
		if peer.Transport == "iroh-p2p" && peer.DevicePubKeyHex != "" {
			return clefpb.StatusCode_STATUS_CODE_OK, "", "", true
		}
		return clefpb.StatusCode_STATUS_CODE_UNAUTHENTICATED, "ERR_PAIRED_DEVICE_REQUIRED", "err.paired_device_required", false
	case rejoin.TrustLocalHostOnly:
		if isLocalIPCTransport(peer.Transport) {
			return clefpb.StatusCode_STATUS_CODE_OK, "", "", true
		}
		return clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, "ERR_NATIVE_HOST_REQUIRED", "err.native_host_required", false
	default:
		return clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, "ERR_NATIVE_HOST_REQUIRED", "err.native_host_required", false
	}
}

func isLocalIPCTransport(transport string) bool {
	return transport == "unix-socket" || transport == "named-pipe"
}

const responseCacheLimit = 512

type responseCache struct {
	mu      sync.Mutex
	entries map[string][]byte
	order   []string
}

func (c *responseCache) get(key string) ([]byte, bool) {
	if key == "" {
		return nil, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	response, ok := c.entries[key]
	return response, ok
}

func (c *responseCache) put(key string, payload []byte) {
	if key == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = make(map[string][]byte)
	}
	if _, cached := c.entries[key]; cached {
		return
	}
	if len(c.order) >= responseCacheLimit {
		delete(c.entries, c.order[0])
		c.order = c.order[1:]
	}
	c.order = append(c.order, key)
	c.entries[key] = payload
}
