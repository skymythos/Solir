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
)

type opHandler func(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error)

type peerConn struct {
	peer             PeerContext
	writer           io.Writer
	writeMu          sync.Mutex
	pendingMu        sync.Mutex
	pendingRPC       map[string]chan *clefpb.RpcResponse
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
		peer:       peer,
		writer:     rw,
		pendingRPC: make(map[string]chan *clefpb.RpcResponse),
	}
	g.addPeer(conn)
	defer g.removePeer(conn)

	subCtx, cancelSub := context.WithCancel(ctx)
	var wg sync.WaitGroup
	defer wg.Wait()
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
		g.spawnBounded(ctx, wg, sem, func() { g.handleClientRPC(ctx, conn, &req) })
	case bus.FrameKindRPCRes:
		var res clefpb.RpcResponse
		if err := proto.Unmarshal(payload, &res); err != nil {
			return
		}
		g.deliverReverseRPCResponse(conn, &res)
	case bus.FrameKindSyncHello:
		var hello clefpb.SyncHello
		if err := proto.Unmarshal(payload, &hello); err != nil {
			return
		}
		g.spawnBounded(ctx, wg, sem, func() { g.handleSyncHello(conn, &hello) })
	case bus.FrameKindPTYChunk:
		g.handleInboundPTYChunk(conn, payload)
	}
}

func (g *Gateway) spawnBounded(ctx context.Context, wg *sync.WaitGroup, sem chan struct{}, fn func()) {
	select {
	case sem <- struct{}{}:
	case <-ctx.Done():
		return
	}
	wg.Go(func() {
		defer func() { <-sem }()
		fn()
	})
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
	payload, err := proto.Marshal(reqMsg)
	if err != nil {
		return nil, err
	}
	reqID := fmt.Sprintf("kreq-%d", g.reqSeq.Add(1))
	ch := make(chan *clefpb.RpcResponse, 1)
	conn.pendingMu.Lock()
	conn.pendingRPC[reqID] = ch
	conn.pendingMu.Unlock()
	defer func() {
		conn.pendingMu.Lock()
		delete(conn.pendingRPC, reqID)
		conn.pendingMu.Unlock()
	}()

	if err := conn.sendProto(bus.FrameKindRPCReq, &clefpb.RpcRequest{
		ReqId:   reqID,
		Op:      op,
		Payload: payload,
	}); err != nil {
		return nil, err
	}
	select {
	case res := <-ch:
		if !res.GetOk() {
			return nil, newRemoteRPCError(res.GetError())
		}
		return res.GetPayload(), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (g *Gateway) deliverReverseRPCResponse(conn *peerConn, res *clefpb.RpcResponse) {
	conn.pendingMu.Lock()
	ch, ok := conn.pendingRPC[res.GetReqId()]
	conn.pendingMu.Unlock()
	if ok {
		select {
		case ch <- res:
		default:
		}
	}
}

func (g *Gateway) addPeer(c *peerConn) {
	g.peersMu.Lock()
	g.peers[c] = struct{}{}
	g.peersMu.Unlock()
}

func (g *Gateway) removePeer(c *peerConn) {
	g.peersMu.Lock()
	delete(g.peers, c)
	g.peersMu.Unlock()
}

func (g *Gateway) anyActivePeer() *peerConn {
	g.peersMu.RLock()
	defer g.peersMu.RUnlock()
	for p := range g.peers {
		return p
	}
	return nil
}

func rpcErrResp(reqID string, rpcErr *clefpb.RpcError) *clefpb.RpcResponse {
	return &clefpb.RpcResponse{
		ReqId: reqID,
		Ok:    false,
		Error: rpcErr,
	}
}
