package rejoin

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"

	"google.golang.org/protobuf/proto"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

var errDetached = errors.New("desktop approval stream detached")

type Replies struct {
	mu      sync.Mutex
	pending map[string]chan *clefpb.RpcResponse
}

func (p *Replies) Pending() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.pending) != 0
}

func (p *Replies) Call(ctx context.Context, lost <-chan struct{}, seq *atomic.Int64, op clefpb.ClefOp, reqMsg proto.Message, send func(*clefpb.RpcRequest) error) (*clefpb.RpcResponse, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-lost:
		return nil, errDetached
	default:
	}
	payload, err := proto.Marshal(reqMsg)
	if err != nil {
		return nil, err
	}
	reqID := fmt.Sprintf("kreq-%d", seq.Add(1))
	ch := make(chan *clefpb.RpcResponse, 1)
	p.mu.Lock()
	if p.pending == nil {
		p.pending = make(map[string]chan *clefpb.RpcResponse)
	}
	p.pending[reqID] = ch
	p.mu.Unlock()
	defer func() {
		p.mu.Lock()
		delete(p.pending, reqID)
		p.mu.Unlock()
	}()

	if err := send(&clefpb.RpcRequest{
		ReqId:   reqID,
		Op:      op,
		Payload: payload,
	}); err != nil {
		if lost == nil {
			return nil, err
		}
		ch = nil
	}
	select {
	case res := <-ch:
		return res, nil
	case <-lost:
		return nil, errDetached
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (p *Replies) Deliver(disconnected <-chan struct{}, res *clefpb.RpcResponse) {
	select {
	case <-disconnected:
		return
	default:
	}
	p.mu.Lock()
	ch, ok := p.pending[res.GetReqId()]
	p.mu.Unlock()
	if ok {
		select {
		case ch <- res:
		default:
		}
	}
}
