package adapters

import (
	"context"
	"fmt"
	"maps"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type CLIOneShotAdapter struct {
	driver sandbox.Driver

	mu      sync.RWMutex
	closed  bool
	tools   map[string]bool
	cancels map[string]context.CancelFunc
}

func NewCLIOneShotAdapter(driver sandbox.Driver) *CLIOneShotAdapter {
	return &CLIOneShotAdapter{
		driver: driver,
		tools: map[string]bool{
			"qwen": true,
			"grok": true,
		},
		cancels: make(map[string]context.CancelFunc),
	}
}

func (a *CLIOneShotAdapter) Name() string {
	return "cli_oneshot"
}

func (a *CLIOneShotAdapter) RegisterTool(toolID string) {
	id := normalizeToolID(toolID)
	if id == "" {
		return
	}
	a.mu.Lock()
	a.tools[id] = true
	a.mu.Unlock()
}

func (a *CLIOneShotAdapter) SupportsTool(toolID string) bool {
	id := normalizeToolID(toolID)
	if id == "" {
		return false
	}
	a.mu.RLock()
	ok := a.tools[id]
	a.mu.RUnlock()
	return ok
}

func (a *CLIOneShotAdapter) Capabilities(_ string) AdapterCapabilities {
	return AdapterCapabilities{
		Interrupt: true,
	}
}

func (a *CLIOneShotAdapter) RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error) {
	if a.driver == nil {
		return TurnResult{}, ErrMissingDriver
	}
	parsed, err := parseTurnRequest(req, sink)
	if err != nil {
		return TurnResult{}, err
	}
	if a.isClosed() {
		return TurnResult{}, ErrAdapterClosed
	}

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	if err := a.registerCancel(parsed.sessionID, cancel); err != nil {
		return TurnResult{}, err
	}
	defer a.unregisterCancel(parsed.sessionID)

	startEv := parsed.baseEvent(EventTurnStarted)
	startEv.Model = parsed.model
	parsed.sink(startEv)

	args := buildOneShotArgs(&parsed)
	prepared, err := a.driver.Prepare(runCtx, parsed.execSpec(args))
	if err != nil {
		return a.emitOneShotError(&parsed, fmt.Errorf("oneshot prepare: %w", err))
	}
	defer runCleanup(prepared)

	outBytes, runErr := prepared.Cmd.CombinedOutput()
	rawOut := parsed.scrub(strings.TrimSpace(string(outBytes)))
	if runErr != nil {
		detail := rawOut
		if detail == "" {
			detail = parsed.scrub(runErr.Error())
		}
		return a.emitOneShotError(&parsed, fmt.Errorf("oneshot %s exited: %w: %s", parsed.toolID, runErr, detail))
	}

	if rawOut != "" {
		textEv := parsed.baseEvent(EventTextDelta)
		textEv.BlockID = firstNonEmpty(parsed.runID, parsed.sessionID) + "-oneshot"
		textEv.Phase = "final_answer"
		textEv.Text = rawOut
		parsed.sink(textEv)
	}

	doneEv := parsed.baseEvent(EventTurnCompleted)
	doneEv.Model = parsed.model
	doneEv.Text = rawOut
	parsed.sink(doneEv)

	return TurnResult{
		Text:  rawOut,
		Model: parsed.model,
		Tier:  TierStructured,
	}, nil
}

func (a *CLIOneShotAdapter) Steer(sessionID, _ string) error {
	if !a.hasActiveCancel(strings.TrimSpace(sessionID)) {
		return ErrSessionNotActive
	}
	return ErrSteerNotSupported
}

func (a *CLIOneShotAdapter) Interrupt(sessionID string) error {
	id := strings.TrimSpace(sessionID)
	a.mu.RLock()
	cancel := a.cancels[id]
	a.mu.RUnlock()
	if cancel == nil {
		return ErrSessionNotActive
	}
	cancel()
	return nil
}

func (a *CLIOneShotAdapter) RespondApproval(sessionID, _, _ string) error {
	if !a.hasActiveCancel(strings.TrimSpace(sessionID)) {
		return ErrSessionNotActive
	}
	return ErrApprovalNotSupported
}

func (a *CLIOneShotAdapter) RespondUserInput(sessionID, _ string, _ map[string][]string) error {
	if !a.hasActiveCancel(strings.TrimSpace(sessionID)) {
		return ErrSessionNotActive
	}
	return ErrUserInputNotSupported
}

func (a *CLIOneShotAdapter) CompactThread(_ context.Context, _ string) error {
	return ErrCompactNotSupported
}

func (a *CLIOneShotAdapter) HasThread(_ string) bool {
	return false
}

func (a *CLIOneShotAdapter) DropSession(_ string) {}

func (a *CLIOneShotAdapter) Close() error {
	a.mu.Lock()
	a.closed = true
	cancels := maps.Clone(a.cancels)
	clear(a.cancels)
	a.mu.Unlock()

	for _, cancel := range cancels {
		cancel()
	}
	return nil
}

func (a *CLIOneShotAdapter) isClosed() bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.closed
}

func (a *CLIOneShotAdapter) registerCancel(sessionID string, cancel context.CancelFunc) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return ErrAdapterClosed
	}
	a.cancels[sessionID] = cancel
	return nil
}

func (a *CLIOneShotAdapter) unregisterCancel(sessionID string) {
	a.mu.Lock()
	delete(a.cancels, sessionID)
	a.mu.Unlock()
}

func (a *CLIOneShotAdapter) hasActiveCancel(sessionID string) bool {
	a.mu.RLock()
	_, ok := a.cancels[sessionID]
	a.mu.RUnlock()
	return ok
}

func (a *CLIOneShotAdapter) emitOneShotError(parsed *parsedTurnRequest, err error) (TurnResult, error) {
	ev := parsed.baseEvent(EventError)
	ev.ErrMsg = parsed.scrub(err.Error())
	parsed.sink(ev)
	return TurnResult{Tier: TierStructured}, err
}

func buildOneShotArgs(parsed *parsedTurnRequest) []string {
	args := make([]string, 0, len(parsed.extraArgs)+6)
	args = append(args, parsed.extraArgs...)
	switch parsed.toolID {
	case "qwen":
		args = append(args, "-p", parsed.prompt, "-o", "json")
		if parsed.model != "" && !strings.EqualFold(parsed.model, "auto") {
			args = append(args, "-m", parsed.model)
		}
	case "grok":
		args = append(args, "-p", parsed.prompt)
		if parsed.model != "" && !strings.EqualFold(parsed.model, "auto") {
			args = append(args, "--model", parsed.model)
		}
	default:
		args = append(args, "-p", parsed.prompt)
	}
	return args
}
