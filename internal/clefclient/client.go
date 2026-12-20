package clefclient

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type Handlers struct {
	OnSyncDelta    func(delta *clefpb.SyncDelta)
	OnSyncSnapshot func(snap *clefpb.SyncSnapshot)
	OnPTYChunk     func(streamID string, data []byte)
	OnReverseRPC   func(ctx context.Context, req *clefpb.RpcRequest) (*clefpb.RpcResponse, error)
}

type Client struct {
	conn     net.Conn
	handlers Handlers

	writeMu sync.Mutex
	pendMu  sync.Mutex
	pending map[string]chan *clefpb.RpcResponse
	reqSeq  atomic.Uint64

	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}
	once   sync.Once
}

func Dial(ctx context.Context, socketPath, bootSecret string, handlers Handlers) (*Client, error) {
	sock := strings.TrimSpace(socketPath)
	if sock == "" {
		return nil, errors.New("socket path is required")
	}
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "unix", sock)
	if err != nil {
		return nil, fmt.Errorf("dial solird socket %s: %w", sock, err)
	}
	if secret := strings.TrimSpace(bootSecret); secret != "" {
		if _, err := io.WriteString(conn, secret+"\n"); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("write boot secret: %w", err)
		}
	}
	runCtx, cancel := context.WithCancel(context.Background())
	c := &Client{
		conn:     conn,
		handlers: handlers,
		pending:  make(map[string]chan *clefpb.RpcResponse),
		ctx:      runCtx,
		cancel:   cancel,
		done:     make(chan struct{}),
	}
	go c.readLoop()
	return c, nil
}

func ReadBootToken(tokenPath string) (string, error) {
	raw, err := os.ReadFile(strings.TrimSpace(tokenPath))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(raw)), nil
}

func (c *Client) Close() error {
	var closeErr error
	c.once.Do(func() {
		c.cancel()
		closeErr = c.conn.Close()
		c.failPending(errors.New("clef client closed"))
	})
	<-c.done
	return closeErr
}

func (c *Client) Done() <-chan struct{} {
	return c.done
}

func (c *Client) Call(ctx context.Context, op clefpb.ClefOp, reqMsg, respMsg proto.Message) error {
	return c.CallWithKey(ctx, op, "", reqMsg, respMsg)
}

func (c *Client) CallWithKey(ctx context.Context, op clefpb.ClefOp, idemKey string, reqMsg, respMsg proto.Message) error {
	var payload []byte
	var err error
	if reqMsg != nil {
		payload, err = proto.Marshal(reqMsg)
		if err != nil {
			return fmt.Errorf("marshal %s request: %w", op.String(), err)
		}
	}
	reqID := fmt.Sprintf("creq-%d", c.reqSeq.Add(1))
	ch := make(chan *clefpb.RpcResponse, 1)
	c.pendMu.Lock()
	if c.ctx.Err() != nil {
		c.pendMu.Unlock()
		return errors.New("clef client closed")
	}
	c.pending[reqID] = ch
	c.pendMu.Unlock()
	defer c.deletePending(reqID)

	wireReq := &clefpb.RpcRequest{
		ReqId:          reqID,
		Op:             op,
		IdempotencyKey: idemKey,
		Payload:        payload,
	}
	if err := c.sendProto(bus.FrameKindRPCReq, wireReq); err != nil {
		return err
	}
	return c.awaitResponse(ctx, op, ch, respMsg)
}

func (c *Client) awaitResponse(ctx context.Context, op clefpb.ClefOp, ch <-chan *clefpb.RpcResponse, respMsg proto.Message) error {
	select {
	case res := <-ch:
		if res == nil {
			return errors.New("clef rpc connection closed")
		}
		if !res.GetOk() {
			return formatRPCError(op, res.GetError())
		}
		if respMsg == nil || len(res.GetPayload()) == 0 {
			return nil
		}
		if err := proto.Unmarshal(res.GetPayload(), respMsg); err != nil {
			return fmt.Errorf("unmarshal %s response: %w", op.String(), err)
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-c.ctx.Done():
		return errors.New("clef client closed")
	}
}

func (c *Client) SendSyncHello(devicePubKeyHex string, cursors []*clefpb.SyncCursor) error {
	return c.sendProto(bus.FrameKindSyncHello, &clefpb.SyncHello{
		DevicePublicKeyHex: strings.TrimSpace(devicePubKeyHex),
		Cursors:            cursors,
	})
}

func (c *Client) SendPTYChunk(streamID string, data []byte) error {
	frame, err := bus.EncodeBinaryChunk(streamID, data)
	if err != nil {
		return err
	}
	return c.sendFrame(bus.FrameKindPTYChunk, frame)
}

func (c *Client) SendHeartbeat() error {
	return c.sendFrame(bus.FrameKindHeartbeat, nil)
}

func (c *Client) sendProto(kind bus.FrameKind, msg proto.Message) error {
	raw, err := proto.Marshal(msg)
	if err != nil {
		return err
	}
	return c.sendFrame(kind, raw)
}

func (c *Client) sendFrame(kind bus.FrameKind, payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return bus.EncodeFrame(c.conn, kind, payload)
}

func (c *Client) deletePending(reqID string) {
	c.pendMu.Lock()
	delete(c.pending, reqID)
	c.pendMu.Unlock()
}

func (c *Client) failPending(err error) {
	c.pendMu.Lock()
	defer c.pendMu.Unlock()
	for id, ch := range c.pending {
		close(ch)
		delete(c.pending, id)
	}
	_ = err
}

func (c *Client) readLoop() {
	defer close(c.done)
	defer func() {
		c.cancel()
		c.failPending(errors.New("stream ended"))
	}()
	for {
		kind, payload, err := bus.DecodeFrame(c.conn)
		if err != nil {
			return
		}
		c.dispatchFrame(kind, payload)
	}
}

func (c *Client) dispatchFrame(kind bus.FrameKind, payload []byte) {
	switch kind {
	case bus.FrameKindRPCRes:
		var res clefpb.RpcResponse
		if err := proto.Unmarshal(payload, &res); err != nil {
			return
		}
		c.deliverResponse(&res)
	case bus.FrameKindSyncDelta:
		c.handleSyncDelta(payload)
	case bus.FrameKindSyncSnapshot:
		c.handleSyncSnapshot(payload)
	case bus.FrameKindPTYChunk:
		c.handlePTYChunk(payload)
	case bus.FrameKindRPCReq:
		go c.handleReverseRPC(payload)
	}
}

func (c *Client) deliverResponse(res *clefpb.RpcResponse) {
	c.pendMu.Lock()
	ch, ok := c.pending[res.GetReqId()]
	c.pendMu.Unlock()
	if !ok {
		return
	}
	select {
	case ch <- res:
	default:
	}
}

func (c *Client) handleSyncDelta(payload []byte) {
	if c.handlers.OnSyncDelta == nil {
		return
	}
	var delta clefpb.SyncDelta
	if err := proto.Unmarshal(payload, &delta); err != nil {
		return
	}
	c.handlers.OnSyncDelta(&delta)
}

func (c *Client) handleSyncSnapshot(payload []byte) {
	if c.handlers.OnSyncSnapshot == nil {
		return
	}
	var snap clefpb.SyncSnapshot
	if err := proto.Unmarshal(payload, &snap); err != nil {
		return
	}
	c.handlers.OnSyncSnapshot(&snap)
}

func (c *Client) handlePTYChunk(payload []byte) {
	if c.handlers.OnPTYChunk == nil {
		return
	}
	id, data, err := bus.DecodeBinaryChunk(payload)
	if err != nil {
		return
	}
	c.handlers.OnPTYChunk(id, data)
}

func (c *Client) handleReverseRPC(payload []byte) {
	var req clefpb.RpcRequest
	if err := proto.Unmarshal(payload, &req); err != nil {
		return
	}
	if c.handlers.OnReverseRPC == nil {
		_ = c.sendProto(bus.FrameKindRPCRes, &clefpb.RpcResponse{
			ReqId: req.GetReqId(),
			Ok:    false,
			Error: &clefpb.RpcError{
				Code:   clefpb.StatusCode_STATUS_CODE_UNIMPLEMENTED,
				Reason: "UNSUPPORTED_REVERSE_OP",
				Detail: req.GetOp().String(),
			},
		})
		return
	}
	res, err := c.handlers.OnReverseRPC(c.ctx, &req)
	if err != nil {
		_ = c.sendProto(bus.FrameKindRPCRes, &clefpb.RpcResponse{
			ReqId: req.GetReqId(),
			Ok:    false,
			Error: &clefpb.RpcError{
				Code:   clefpb.StatusCode_STATUS_CODE_INTERNAL,
				Reason: "REVERSE_RPC_FAILED",
				Detail: err.Error(),
			},
		})
		return
	}
	if res == nil {
		res = &clefpb.RpcResponse{ReqId: req.GetReqId(), Ok: true}
	}
	if res.ReqId == "" {
		res.ReqId = req.GetReqId()
	}
	_ = c.sendProto(bus.FrameKindRPCRes, res)
}

func formatRPCError(op clefpb.ClefOp, rpcErr *clefpb.RpcError) error {
	if rpcErr == nil {
		return fmt.Errorf("%s failed", op.String())
	}
	detail := strings.TrimSpace(rpcErr.GetDetail())
	reason := strings.TrimSpace(rpcErr.GetReason())
	if detail != "" {
		return fmt.Errorf("%s (%s): %s", op.String(), reason, detail)
	}
	return fmt.Errorf("%s (%s)", op.String(), reason)
}
