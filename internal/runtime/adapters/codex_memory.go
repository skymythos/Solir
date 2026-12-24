package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"unicode/utf8"
)

type MemoryPreferences struct {
	Use, Generate, InheritUse bool
}

func (p *MemoryPreferences) config() map[string]bool {
	if p == nil {
		return nil
	}
	config := map[string]bool{"memories.generate_memories": p.Generate}
	if !p.InheritUse {
		config["memories.use_memories"] = p.Use
	}
	return config
}

func (w *codexWorker) setMemoryMode(ctx context.Context, id string, enabled bool) error {
	mode := "disabled"
	if enabled {
		mode = "enabled"
	}
	scoped, cancel := context.WithTimeout(ctx, codexControlTimeout)
	defer cancel()
	_, err := w.call(scoped, "thread/memoryMode/set", map[string]string{"threadId": id, "mode": mode})
	if err != nil {
		return fmt.Errorf("codex thread memory mode: %w", err)
	}
	return nil
}

func (r *Router) memoryWorker(sessionID, threadID string) *codexWorker {
	if threadID == "" || sessionID == "" {
		return nil
	}
	adapter, ok := r.threadAdapter(sessionID).(*CodexAppServerAdapter)
	if !ok {
		return nil
	}
	worker, id := adapter.lookupThreadWorker(sessionID)
	if id != threadID {
		return nil
	}
	return worker
}

func (r *Router) HasThreadMemory(sessionID string, ref CodexReference) bool {
	worker := r.memoryWorker(sessionID, ref.ThreadID)
	if worker == nil || ref.Account == "" {
		return false
	}
	owner := worker.processOwner(sessionID)
	return owner.thread == ref.ThreadID && owner.account == ref.Account
}

func (r *Router) withMemoryThread(ctx context.Context, sessionID string, ref CodexReference, apply func(*codexWorker) error) (bool, error) {
	worker := r.memoryWorker(sessionID, ref.ThreadID)
	if worker == nil {
		return false, nil
	}
	worker.processMu.Lock()
	defer worker.processMu.Unlock()
	owner := worker.processOwner(sessionID)
	if owner.thread != ref.ThreadID || owner.account == "" || owner.account != ref.Account {
		return false, ErrSessionNotActive
	}
	if worker.accountBinding(ctx) != owner.account || worker.processOwner(sessionID) != owner {
		return false, ErrSessionNotActive
	}
	if err := apply(worker); err != nil {
		return false, err
	}
	if worker.processOwner(sessionID) != owner || worker.accountBinding(ctx) != owner.account {
		return false, ErrSessionNotActive
	}
	return true, nil
}
func (r *Router) SetMemoryMode(ctx context.Context, sessionID string, ref CodexReference, enabled bool) (bool, error) {
	return r.withMemoryThread(ctx, sessionID, ref, func(w *codexWorker) error { return w.setMemoryMode(ctx, ref.ThreadID, enabled) })
}
func (r *Router) ReadThreadMemory(ctx context.Context, sessionID string, ref CodexReference) (string, error) {
	var summary string
	active, err := r.withMemoryThread(ctx, sessionID, ref, func(w *codexWorker) error {
		result, err := w.readSummary(ctx, ref.ThreadID)
		summary = result
		return err
	})
	if err != nil {
		return "", err
	}
	if !active {
		return "", ErrSessionNotActive
	}
	return summary, nil
}
func (worker *codexWorker) readSummary(ctx context.Context, threadID string) (string, error) {
	scoped, cancel := context.WithTimeout(ctx, codexControlTimeout)
	defer cancel()
	raw, err := worker.call(scoped, "thread/memory/read", map[string]string{"threadId": threadID})
	if err != nil {
		return "", err
	}
	var value struct {
		Summary string `json:"summary"`
	}
	if json.Unmarshal(raw, &value) != nil || !utf8.ValidString(value.Summary) || len(value.Summary) > 32768 {
		return "", errors.New("invalid thread memory summary")
	}
	return value.Summary, nil
}
