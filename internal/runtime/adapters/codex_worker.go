package adapters

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

const workerBufferSize = 64 * 1024

type codexWorker struct {
	*rpcWorker
	key codexWorkerKey

	scrubMu sync.RWMutex
	scrubFn func(string) string

	stateMu   sync.Mutex
	processMu sync.Mutex
	owners    map[string]processOwner
	threads   map[string]string
	turns     map[string]*codexActiveTurn

	onExit func(*codexWorker)
}

func (a *CodexAppServerAdapter) acquireWorker(ctx context.Context, parsed *parsedTurnRequest) (*codexWorker, error) {
	key := codexWorkerKey{
		binaryPath:   parsed.binaryPath,
		workDir:      parsed.workDir,
		isolationKey: parsed.workerIsolationKey,
		readOnly:     parsed.execSpecBase.ReadOnlyWorkDir, allowDirect: parsed.execSpecBase.AllowDirect,
	}
	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return nil, ErrAdapterClosed
	}
	existing := a.workers[key]
	if existing != nil && !existing.broken.Load() {
		a.mu.Unlock()
		return existing, nil
	}
	if existing != nil {
		delete(a.workers, key)
	}
	a.mu.Unlock()

	if existing != nil {
		existing.shutdown(errors.New("codex worker replaced"))
	}
	fresh, err := a.spawnCodexWorker(ctx, key, parsed)
	if err != nil {
		return nil, err
	}

	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		fresh.shutdown(ErrAdapterClosed)
		return nil, ErrAdapterClosed
	}
	if current := a.workers[key]; current != nil && !current.broken.Load() {
		a.mu.Unlock()
		fresh.shutdown(errors.New("codex worker deduplicated"))
		return current, nil
	}
	a.workers[key] = fresh
	a.mu.Unlock()
	return fresh, nil
}

func (a *CodexAppServerAdapter) spawnCodexWorker(
	ctx context.Context,
	key codexWorkerKey,
	parsed *parsedTurnRequest,
) (*codexWorker, error) {
	args := append([]string{"app-server", "--listen", "stdio://"}, parsed.extraArgs...)
	client, stdout, stderr, err := startRPCWorker(a.driver, parsed.execSpec(args), "codex app-server")
	if err != nil {
		return nil, err
	}
	w := &codexWorker{
		rpcWorker: client,
		key:       key,
		scrubFn:   parsed.scrub,
		threads:   make(map[string]string),
		turns:     make(map[string]*codexActiveTurn),
		onExit:    a.detachWorker,
	}
	go func() {
		defer close(w.stderrDone)
		drainStderr(stderr, w.getScrub, w.stderr)
	}()
	go w.readLoop(stdout)

	if err := w.initialize(ctx); err != nil {
		w.shutdown(err)
		return nil, err
	}
	return w, nil
}

func (a *CodexAppServerAdapter) detachWorker(w *codexWorker) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.workers[w.key] == w {
		delete(a.workers, w.key)
	}
}

func (w *codexWorker) initialize(ctx context.Context) error {
	initCtx, cancel := codexInitBudget.bind(ctx)
	defer cancel()
	_, err := w.call(initCtx, codexInitialize, codexInitializeParams{
		ClientInfo:   codexClientInfo{Name: "solir", Version: "1.0.0"},
		Capabilities: map[string]bool{"experimentalApi": true},
	})
	if err != nil {
		return fmt.Errorf("codex initialize: %w", err)
	}
	if err := w.notify(codexInitialized, struct{}{}); err != nil {
		return fmt.Errorf("codex initialized notification: %w", err)
	}
	return nil
}

func (w *codexWorker) readLoop(stdout io.ReadCloser) {
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, workerBufferSize), maxCodexLineBytes)
	for sc.Scan() {
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		w.dispatchLine(line)
	}
	scanErr := sc.Err()
	if scanErr != nil {
		w.broken.Store(true)
		w.cancel()
	}
	<-w.stderrDone
	waitErr := w.prepared.Cmd.Wait()
	runCleanup(w.prepared)

	exitErr := buildWorkerExitError("codex app-server", scanErr, waitErr, w.stderr)
	w.failAll(exitErr)
	if w.onExit != nil {
		w.onExit(w)
	}
	close(w.doneCh)
}

func (w *codexWorker) dispatchLine(line []byte) {
	w.dispatchRPC(line, w.routeServerEvent)
}

func (w *codexWorker) routeServerEvent(env jsonRPCEnvelope) {
	if env.Method == codexRawResponseItemCompleted {
		image := codexRawImage(env.Params)
		if image == nil {
			return
		}
		if turn := w.lookupTurnForThread(image.ThreadID); turn != nil {
			turn.queue.push(codexQueuedEvent{rawImage: image}, false)
		}
		return
	}
	var h codexNotificationHeader
	if json.Unmarshal(env.Params, &h) != nil {
		return
	}
	if h.Turn != nil {
		h.ThreadID = firstNonEmpty(h.ThreadID, h.Turn.ThreadID)
		h.TurnID = firstNonEmpty(h.TurnID, h.Turn.ID)
	}
	turn := w.lookupTurnForThread(h.ThreadID)
	if turn == nil {
		return
	}
	terminal := isCodexPriorityMethod(env.Method)
	turn.queue.push(codexQueuedEvent{envelope: env, turnID: h.TurnID}, terminal)
}

func (w *codexWorker) lookupTurnForThread(threadID string) *codexActiveTurn {
	w.stateMu.Lock()
	defer w.stateMu.Unlock()
	if threadID != "" {
		return w.turns[threadID]
	}
	if len(w.turns) != 1 {
		return nil
	}
	for _, turn := range w.turns {
		return turn
	}
	return nil
}

func (w *codexWorker) failAll(err error) {
	w.failPending(err)

	w.stateMu.Lock()
	for _, turn := range w.turns {
		turn.queue.closeWithErr(err)
	}
	w.stateMu.Unlock()
}

func (w *codexWorker) shutdown(reason error) {
	w.broken.Store(true)
	closeQuietly(w.stdin, "codex stdin")
	w.cancel()
	<-w.doneCh
	w.failAll(reason)
}

func (w *codexWorker) setScrub(fn func(string) string) {
	w.scrubMu.Lock()
	w.scrubFn = fn
	w.scrubMu.Unlock()
}

func (w *codexWorker) getScrub() func(string) string {
	w.scrubMu.RLock()
	fn := w.scrubFn
	w.scrubMu.RUnlock()
	if fn == nil {
		return identityScrub
	}
	return fn
}
