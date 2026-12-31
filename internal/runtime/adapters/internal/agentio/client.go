package agentio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"sync"
	"sync/atomic"
)

type Receiver interface {
	Resolve(Reply)
	Fail(error)
}

type rpcResponse chan Reply

func (ch rpcResponse) Resolve(rep Reply) { ch <- rep }
func (ch rpcResponse) Fail(err error)    { ch <- Reply{Err: err} }

type Client struct {
	name       string
	process    *Process
	cancel     context.CancelFunc
	stopOnce   sync.Once
	Input      io.WriteCloser
	writeMu    sync.Mutex
	seq        atomic.Int64
	stderr     *Stderr
	stderrDone chan struct{}
	doneCh     chan struct{}
	broken     atomic.Bool
	pendingMu  sync.Mutex
	pending    map[string]Receiver
}

func NewClient(name string, stdin io.WriteCloser) *Client {
	return &Client{
		name:       name,
		Input:      stdin,
		stderr:     NewStderr(DefaultStderrCap),
		pending:    make(map[string]Receiver),
		stderrDone: make(chan struct{}),
		doneCh:     make(chan struct{}),
	}
}

func StartClient(driver Driver, spec Spec, name string) (*Client, io.ReadCloser, io.ReadCloser, error) {
	ctx, cancel := context.WithCancel(context.Background())
	process, err := Start(ctx, driver, spec, name)
	if err != nil {
		cancel()
		return nil, nil, nil, err
	}
	w := NewClient(name, process.Stdin)
	w.process = process
	w.cancel = cancel
	return w, process.Stdout, process.Stderr, nil
}

var ErrRPCOverload = errors.New("adapters: pending RPC queue limit reached")

func (w *Client) Seatbelt() bool {
	return w.process != nil && w.process.prepared.Cmd.Path == "/usr/bin/sandbox-exec"
}
func (w *Client) Broken() bool { return w.broken.Load() }
func (w *Client) Stop() {
	w.stopOnce.Do(func() {
		w.broken.Store(true)
		Close(w.Input, w.name+" stdin")
		if w.cancel != nil {
			w.cancel()
		}
	})
}

func (w *Client) NextID() int64         { return w.seq.Add(1) }
func (w *Client) Done() <-chan struct{} { return w.doneCh }
func (w *Client) Finish()               { close(w.doneCh) }
func (w *Client) Pending() int {
	w.pendingMu.Lock()
	defer w.pendingMu.Unlock()
	return len(w.pending)
}

func (w *Client) ReadStderr(stderr io.Reader, scrub func() func(string) string) {
	defer close(w.stderrDone)
	DrainStderr(stderr, scrub, w.stderr)
}

func (w *Client) AwaitExit(scanErr error) error {
	if scanErr != nil {
		w.Stop()
	}
	<-w.stderrDone
	waitErr := w.process.Wait()
	w.process.Cleanup()
	if message := w.stderr.Text(); message != "" {
		return fmt.Errorf("%s terminated: %s", w.name, message)
	}
	if scanErr != nil {
		return fmt.Errorf("%s stream error: %w", w.name, scanErr)
	}
	if waitErr != nil {
		return fmt.Errorf("%s exited: %w", w.name, waitErr)
	}
	return fmt.Errorf("%s closed stdout", w.name)
}

func (w *Client) Call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	return w.CallID(ctx, w.seq.Add(1), method, params)
}

func (w *Client) CallID(ctx context.Context, id int64, method string, params any) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	response := make(rpcResponse, 1)
	key, err := w.SendRequest(id, method, params, response)
	if err != nil {
		return nil, err
	}
	select {
	case rep := <-response:
		return rep.Result, rep.Err
	case <-ctx.Done():
		w.DeletePending(key)
		return nil, ctx.Err()
	}
}

func (w *Client) SendRequest(id int64, method string, params any, receiver Receiver) (string, error) {
	key := strconv.FormatInt(id, 10)
	if err := w.reserve(key, receiver); err != nil {
		return "", err
	}
	req := Request{JSONRPC: "2.0", ID: id, Method: method, Params: params}
	if err := WriteJSONLine(w.Input, &w.writeMu, req); err != nil {
		w.DeletePending(key)
		return "", err
	}
	return key, nil
}

func (w *Client) reserve(key string, receiver Receiver) error {
	w.pendingMu.Lock()
	defer w.pendingMu.Unlock()
	if w.broken.Load() {
		return fmt.Errorf("%s is closed", w.name)
	}
	if len(w.pending) >= MaxPendingCalls {
		return ErrRPCOverload
	}
	if _, exists := w.pending[key]; exists {
		return errors.New("duplicate RPC request id")
	}
	w.pending[key] = receiver
	return nil
}

func (w *Client) DeletePending(key string) Receiver {
	w.pendingMu.Lock()
	defer w.pendingMu.Unlock()
	receiver := w.pending[key]
	delete(w.pending, key)
	return receiver
}

func (w *Client) FailPending(err error) {
	w.pendingMu.Lock()
	w.broken.Store(true)
	pending := w.pending
	w.pending = nil
	w.pendingMu.Unlock()
	for _, receiver := range pending {
		receiver.Fail(err)
	}
}

func (w *Client) DispatchRPC(line []byte, route func(Envelope)) {
	var env Envelope
	if err := json.Unmarshal(line, &env); err != nil {
		return
	}
	if env.Method != "" {
		route(env)
		return
	}
	if key := ID(env.ID); key != "" {
		w.resolvePending(key, env)
	}
}

func (w *Client) resolvePending(key string, env Envelope) {
	receiver := w.DeletePending(key)
	if receiver == nil {
		return
	}
	rep := Reply{Result: env.Result}
	if env.Error != nil {
		rep.Err = env.Error
	}
	receiver.Resolve(rep)
}

func (w *Client) Respond(id json.RawMessage, result any, rpcErr *RPCError) error {
	return WriteJSONLine(w.Input, &w.writeMu, Response{
		JSONRPC: "2.0", ID: id, Result: result, Error: rpcErr,
	})
}

func (w *Client) Notify(method string, params any) error {
	if w.broken.Load() {
		return fmt.Errorf("%s is closed", w.name)
	}
	return WriteJSONLine(w.Input, &w.writeMu, Notification{JSONRPC: "2.0", Method: method, Params: params})
}
