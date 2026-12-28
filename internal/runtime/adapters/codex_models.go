package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
)

const (
	codexModelPageSize   = 100
	maxCodexModelPages   = 8
	maxCodexModelEfforts = 32
	maxCodexCursorBytes  = 4096
)

type codexModelCatalog struct {
	account string
	options []RuntimeModelOption
}

type codexModelListParams struct {
	Limit         int    `json:"limit"`
	IncludeHidden bool   `json:"includeHidden"`
	Cursor        string `json:"cursor,omitempty"`
}

type codexModelPage struct {
	Data       []json.RawMessage `json:"data"`
	NextCursor string            `json:"nextCursor"`
}

type codexModel struct {
	Model         string `json:"model"`
	DisplayName   string `json:"displayName"`
	Hidden        bool   `json:"hidden"`
	DefaultEffort string `json:"defaultReasoningEffort"`
	Efforts       []struct {
		Effort string `json:"reasoningEffort"`
	} `json:"supportedReasoningEfforts"`
}

func (r TurnRequest) NativeCodexModels() bool {
	_, routed := r.Env["SOLIR_MAAS_API_KEY"]
	return normalizeToolID(r.ToolID) == "codex" && !routed
}

func (w *codexWorker) listModels(ctx context.Context, account string) *codexModelCatalog {
	params := codexModelListParams{Limit: codexModelPageSize}
	catalog := &codexModelCatalog{account: account}
	seen := make(map[string]bool)
	for range maxCodexModelPages {
		raw, err := w.call(ctx, codexModelList, params)
		var page codexModelPage
		if err != nil || json.Unmarshal(raw, &page) != nil || page.Data == nil || len(page.Data) > codexModelPageSize {
			return nil
		}
		for _, item := range page.Data {
			catalog.addModel(item)
		}
		if page.NextCursor == "" && len(catalog.options) > 0 {
			return catalog
		}
		if page.NextCursor == "" || seen[page.NextCursor] || len(page.NextCursor) > maxCodexCursorBytes {
			return nil
		}
		seen[page.NextCursor] = true
		params.Cursor = page.NextCursor
	}
	return nil
}

func (c *codexModelCatalog) addModel(raw json.RawMessage) {
	var row codexModel
	if json.Unmarshal(raw, &row) != nil || row.Hidden || len(row.Efforts) > maxCodexModelEfforts {
		return
	}
	if !validCodexOption(row.Model) || resolveCodexWireModel(row.Model) == "" || c.find(row.Model) != nil {
		return
	}
	option := RuntimeModelOption{Model: row.Model, DisplayName: publicOption(row.DisplayName)}
	for _, level := range row.Efforts {
		if validCodexOption(level.Effort) && !slices.Contains(option.EffortLevels, level.Effort) {
			option.EffortLevels = append(option.EffortLevels, level.Effort)
		}
	}
	if slices.Contains(option.EffortLevels, row.DefaultEffort) {
		option.DefaultEffort = row.DefaultEffort
	}
	c.options = append(c.options, option)
}

func validCodexOption(value string) bool {
	return publicOption(value) != "" && strings.IndexFunc(value, unicode.IsSpace) == -1 && strings.IndexFunc(value, unicode.IsControl) == -1
}

func (c *codexModelCatalog) find(model string) *RuntimeModelOption {
	for i := range c.options {
		if c.options[i].Model == model {
			return &c.options[i]
		}
	}
	return nil
}

func (c *codexModelCatalog) checkSelection(model, effort string) error {
	if model == "" {
		return nil
	}
	selected := c.find(model)
	if selected == nil {
		return fmt.Errorf("%w: %w: choose an available Codex model for this account", ErrInvalidRequest, ErrSessionConfiguration)
	}
	if effort != "" && !slices.Contains(selected.EffortLevels, effort) {
		return fmt.Errorf("%w: %w: choose an available effort for this Codex model", ErrInvalidRequest, ErrSessionConfiguration)
	}
	return nil
}

func (c *codexModelCatalog) sessionOptions(model, effort string) *SessionOptions {
	options := &SessionOptions{CurrentModel: model, CurrentEffort: effort}
	for _, option := range c.options {
		options.Models = append(options.Models, option.Model)
		option.EffortLevels = slices.Clone(option.EffortLevels)
		options.ModelOptions = append(options.ModelOptions, option)
		if option.Model == model {
			options.EffortLevels = slices.Clone(option.EffortLevels)
		}
	}
	return options
}

type codexModelSession struct {
	worker  *codexWorker
	catalog *codexModelCatalog
	model   string
	effort  string
}

func (a *CodexAppServerAdapter) SessionCapabilities(toolID, sid string) (Capabilities, bool) {
	a.mu.Lock()
	s := a.models[sid]
	if !a.SupportsTool(toolID) || s == nil || s.catalog == nil || s.worker.broken.Load() || s.worker.models.Load() != s.catalog || a.workers[s.worker.key] != s.worker {
		a.mu.Unlock()
		return Capabilities{}, false
	}
	snapshot := *s
	a.mu.Unlock()
	caps := a.Capabilities()
	caps.Options = snapshot.catalog.sessionOptions(snapshot.model, snapshot.effort)
	return caps, true
}

func (a *CodexAppServerAdapter) prepareCodexSession(ctx context.Context, w *codexWorker, p *parsedTurnRequest, native bool) error {
	session := &codexModelSession{worker: w}
	a.mu.Lock()
	previous := a.models[p.sessionID]
	a.models[p.sessionID] = session
	a.mu.Unlock()

	var catalog *codexModelCatalog
	err := w.bindThreadAccount(ctx, p)
	if err == nil && native {
		catalog, err = w.modelsForAccount(ctx, p)
	}
	a.mu.Lock()
	if a.models[p.sessionID] != session || a.workers[w.key] != w || w.broken.Load() {
		a.mu.Unlock()
		return ErrSessionNotActive
	}
	if catalog == nil {
		delete(a.models, p.sessionID)
		a.mu.Unlock()
		if previous != nil && previous.catalog != nil {
			p.sink(p.baseEvent(EventCapabilitiesChanged))
		}
		return err
	}
	session.catalog = catalog
	if previous != nil && previous.catalog == catalog {
		session.model, session.effort = previous.model, previous.effort
	}
	a.mu.Unlock()
	err = catalog.checkSelection(resolveCodexWireModel(p.model), p.effort)
	if err != nil {
		p.sink(p.baseEvent(EventCapabilitiesChanged))
	}
	return err
}

func (w *codexWorker) modelsForAccount(ctx context.Context, p *parsedTurnRequest) (*codexModelCatalog, error) {
	lookup, cancel := codexModelListBudget.bind(ctx)
	defer cancel()
	account := p.threadAccount()
	if p.thread == nil {
		account = w.accountBinding(lookup)
	}
	if account == "" {
		return nil, nil
	}
	w.models.CompareAndSwap(nil, &codexModelCatalog{account: account})
	current := w.models.Load()
	if current == nil || current.account != account {
		return nil, errors.New("the Codex model list is no longer current")
	}
	if len(current.options) != 0 {
		return current, nil
	}
	catalog := w.listModels(lookup, account)
	if catalog == nil {
		return nil, nil
	}
	verified := w.accountBinding(lookup)
	if lookup.Err() != nil {
		return nil, nil
	}
	if verified != account {
		return nil, errors.New("the Codex account changed during model discovery")
	}
	w.models.CompareAndSwap(current, catalog)
	current = w.models.Load()
	if current == nil || current.account != account || len(current.options) == 0 {
		return nil, errors.New("the Codex model list is no longer current")
	}
	return current, nil
}

func (w *codexWorker) invalidateModels() {
	if w.models.Swap(nil) == nil {
		return
	}
	w.stateMu.Lock()
	defer w.stateMu.Unlock()
	for _, turn := range w.turns {
		turn.queue.push(codexQueuedEvent{envelope: jsonRPCEnvelope{Method: codexAccountUpdated}}, false)
	}
}

func (a *CodexAppServerAdapter) confirmCodexSelection(turn *codexActiveTurn, p *parsedTurnRequest) {
	a.mu.Lock()
	s := a.models[turn.sessionID]
	if s == nil || s.catalog == nil || s.worker != turn.worker || a.active[turn.sessionID] != turn {
		a.mu.Unlock()
		return
	}
	s.model, s.effort = resolveCodexWireModel(p.model), p.effort
	a.mu.Unlock()
	p.sink(p.baseEvent(EventCapabilitiesChanged))
}
