package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"sync"
	"sync/atomic"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type rpcReceiver interface {
	resolve(rpcReply)
	fail(error)
}

type rpcResponse chan rpcReply

func (ch rpcResponse) resolve(rep rpcReply) { ch <- rep }
func (ch rpcResponse) fail(err error)       { ch <- rpcReply{err: err} }

type rpcWorker struct {
	name       string
	prepared   *sandbox.PreparedCmd
	cancel     context.CancelFunc
	stdin      io.WriteCloser
	writeMu    sync.Mutex
	seq        atomic.Int64
	stderr     *cappedRing
	stderrDone chan struct{}
	doneCh     chan struct{}
	broken     atomic.Bool
	pendingMu  sync.Mutex
	pending    map[string]rpcReceiver
}

func newRPCWorker(name string, stdin io.WriteCloser) *rpcWorker {
	return &rpcWorker{
		name:       name,
		stdin:      stdin,
		stderr:     newCappedRing(defaultStderrCap),
		pending:    make(map[string]rpcReceiver),
		stderrDone: make(chan struct{}),
		doneCh:     make(chan struct{}),
	}
}

func startRPCWorker(driver sandbox.Driver, spec sandbox.ExecSpec, name string) (*rpcWorker, io.ReadCloser, io.ReadCloser, error) {
	ctx, cancel := context.WithCancel(context.Background())
	prepared, err := driver.Prepare(ctx, spec)
	if err != nil {
		cancel()
		return nil, nil, nil, fmt.Errorf("prepare %s: %w", name, err)
	}
	stdin, stdout, stderr, err := openCommandPipes(prepared)
	if err != nil {
		cancel()
		runCleanup(prepared)
		return nil, nil, nil, err
	}
	if err := prepared.Cmd.Start(); err != nil {
		closeQuietly(stdin, name+" stdin")
		closeQuietly(stdout, name+" stdout")
		closeQuietly(stderr, name+" stderr")
		cancel()
		runCleanup(prepared)
		return nil, nil, nil, fmt.Errorf("start %s: %w", name, err)
	}
	w := newRPCWorker(name, stdin)
	w.prepared = prepared
	w.cancel = cancel
	return w, stdout, stderr, nil
}

func (w *rpcWorker) readStderr(stderr io.Reader, scrub func() func(string) string) {
	defer close(w.stderrDone)
	drainStderr(stderr, scrub, w.stderr)
}

func (w *rpcWorker) awaitExit(scanErr error) error {
	<-w.stderrDone
	waitErr := w.prepared.Cmd.Wait()
	runCleanup(w.prepared)
	if message := w.stderr.text(); message != "" {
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

func (w *rpcWorker) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	return w.callID(ctx, w.seq.Add(1), method, params)
}

func (w *rpcWorker) callID(ctx context.Context, id int64, method string, params any) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	response := make(rpcResponse, 1)
	key, err := w.sendRequest(id, method, params, response)
	if err != nil {
		return nil, err
	}
	select {
	case rep := <-response:
		return rep.result, rep.err
	case <-ctx.Done():
		w.deletePending(key)
		return nil, ctx.Err()
	}
}

func (w *rpcWorker) sendRequest(id int64, method string, params any, receiver rpcReceiver) (string, error) {
	key := strconv.FormatInt(id, 10)
	if err := w.reserve(key, receiver); err != nil {
		return "", err
	}
	req := jsonRPCRequest{JSONRPC: "2.0", ID: id, Method: method, Params: params}
	if err := writeJSONLine(w.stdin, &w.writeMu, req); err != nil {
		w.deletePending(key)
		return "", err
	}
	return key, nil
}

func (w *rpcWorker) reserve(key string, receiver rpcReceiver) error {
	w.pendingMu.Lock()
	defer w.pendingMu.Unlock()
	if w.broken.Load() {
		return fmt.Errorf("%s is closed", w.name)
	}
	if len(w.pending) >= maxPendingRPCCalls {
		return ErrRPCOverload
	}
	if _, exists := w.pending[key]; exists {
		return errors.New("duplicate RPC request id")
	}
	w.pending[key] = receiver
	return nil
}

func (w *rpcWorker) deletePending(key string) rpcReceiver {
	w.pendingMu.Lock()
	defer w.pendingMu.Unlock()
	receiver := w.pending[key]
	delete(w.pending, key)
	return receiver
}

func (w *rpcWorker) failPending(err error) {
	w.pendingMu.Lock()
	w.broken.Store(true)
	pending := w.pending
	w.pending = nil
	w.pendingMu.Unlock()
	for _, receiver := range pending {
		receiver.fail(err)
	}
}

func (w *rpcWorker) dispatchRPC(line []byte, route func(jsonRPCEnvelope)) {
	var env jsonRPCEnvelope
	if err := json.Unmarshal(line, &env); err != nil {
		return
	}
	if env.Method != "" {
		route(env)
		return
	}
	if key := normalizeRPCID(env.ID); key != "" {
		w.resolvePending(key, env)
	}
}

func (w *rpcWorker) resolvePending(key string, env jsonRPCEnvelope) {
	receiver := w.deletePending(key)
	if receiver == nil {
		return
	}
	rep := rpcReply{result: env.Result}
	if env.Error != nil {
		rep.err = env.Error
	}
	receiver.resolve(rep)
}

func (w *rpcWorker) respond(id json.RawMessage, result any, rpcErr *jsonRPCError) error {
	return writeJSONLine(w.stdin, &w.writeMu, jsonRPCResponse{
		JSONRPC: "2.0", ID: id, Result: result, Error: rpcErr,
	})
}

func (w *rpcWorker) notify(method string, params any) error {
	if w.broken.Load() {
		return fmt.Errorf("%s is closed", w.name)
	}
	return writeJSONLine(w.stdin, &w.writeMu, jsonRPCNotification{JSONRPC: "2.0", Method: method, Params: params})
}

func openCommandPipes(prepared *sandbox.PreparedCmd) (io.WriteCloser, io.ReadCloser, io.ReadCloser, error) {
	stdin, err := prepared.Cmd.StdinPipe()
	if err != nil {
		return nil, nil, nil, fmt.Errorf("open stdin pipe: %w", err)
	}
	stdout, err := prepared.Cmd.StdoutPipe()
	if err != nil {
		closeQuietly(stdin, "stdin")
		return nil, nil, nil, fmt.Errorf("open stdout pipe: %w", err)
	}
	stderr, err := prepared.Cmd.StderrPipe()
	if err != nil {
		closeQuietly(stdin, "stdin")
		closeQuietly(stdout, "stdout")
		return nil, nil, nil, fmt.Errorf("open stderr pipe: %w", err)
	}
	return stdin, stdout, stderr, nil
}
