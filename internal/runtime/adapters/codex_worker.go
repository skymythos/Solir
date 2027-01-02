package adapters

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

type codexWorker struct {
	*agentio.Client
	key codexWorkerKey

	scrubMu sync.RWMutex
	scrubFn func(string) string

	stateMu        sync.Mutex
	processMu      sync.Mutex
	owners         map[string]processOwner
	threads        map[string]string
	turns          map[string]*codexActiveTurn
	models         atomic.Pointer[codexModelCatalog]
	modelEpoch     atomic.Uint64
	initialCatalog atomic.Bool

	idleTimer   *time.Timer
	activeTurns atomic.Int32
	lastUsed    atomic.Int64
	ephemeral   atomic.Bool

	onExit func(*codexWorker)
}

func (a *CodexAppServerAdapter) spawnCodexWorker(
	ctx context.Context,
	key codexWorkerKey,
	parsed *parsedTurnRequest,
) (*codexWorker, error) {
	args := append([]string{"app-server", "--listen", "stdio://"}, parsed.extraArgs...)
	client, stdout, stderr, err := agentio.StartClient(a.driver, parsed.execSpec(args), "codex app-server")
	if err != nil {
		return nil, err
	}
	w := &codexWorker{
		Client:  client,
		key:     key,
		scrubFn: parsed.scrub,
		threads: make(map[string]string),
		turns:   make(map[string]*codexActiveTurn),
		onExit:  a.detachWorker,
	}
	w.initialCatalog.Store(true)
	w.lastUsed.Store(time.Now().UnixNano())
	go w.ReadStderr(stderr, w.getScrub)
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
	w.stopIdleTimer()
	maps.DeleteFunc(a.models, func(_ string, s *codexModelSession) bool { return s.worker == w })
	if a.workers[w.key] == w {
		delete(a.workers, w.key)
	}
}

func (w *codexWorker) initialize(ctx context.Context) error {
	initCtx, cancel := codexInitBudget.bind(ctx)
	defer cancel()
	_, err := w.Call(initCtx, codexInitialize, codexInitializeParams{
		ClientInfo:   agentio.ClientInfo{Name: "solir", Version: "1.0.0"},
		Capabilities: map[string]bool{"experimentalApi": true},
	})
	if err != nil {
		return fmt.Errorf("codex initialize: %w", err)
	}
	if err := w.Notify(codexInitialized, struct{}{}); err != nil {
		return fmt.Errorf("codex initialized notification: %w", err)
	}
	return nil
}

func (w *codexWorker) readLoop(stdout io.ReadCloser) {
	scanErr := agentio.ScanJSONObjects(stdout, maxCodexLineBytes, w.dispatchLine)
	w.failAll(w.AwaitExit(scanErr))
	if w.onExit != nil {
		w.onExit(w)
	}
	w.Finish()
}

func (w *codexWorker) dispatchLine(line []byte) {
	w.DispatchRPC(line, w.routeServerEvent)
}

func (w *codexWorker) routeServerEvent(env agentio.Envelope) {
	if env.Method == codexAccountUpdated && isCodexRoutingReadyAccountUpdate(env.Params) {
		return
	}
	if env.Method == codexAccountUpdated || env.Method == codexModelListChanged {
		if env.Method == codexModelListChanged {
			w.initialCatalog.Store(false)
		}
		w.invalidateModels()
		return
	}
	if env.Method == codexRawResponseItemCompleted {
		image := codexRawImage(env.Params)
		if image == nil {
			return
		}
		if turn := w.lookupTurnForThread(image.ThreadID); turn != nil {
			turn.queue.Push(codexQueuedEvent{rawImage: image}, false)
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
	turn.queue.Push(codexQueuedEvent{envelope: env, turnID: h.TurnID}, terminal)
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
	w.models.Store(nil)
	w.FailPending(err)

	w.stateMu.Lock()
	for _, turn := range w.turns {
		turn.queue.CloseWithErr(err)
	}
	w.stateMu.Unlock()
}

func (w *codexWorker) shutdown(reason error) {
	w.Stop()
	<-w.Done()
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
