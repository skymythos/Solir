package adapters

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"unicode"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

const (
	codexModelPageSize   = 100
	maxCodexModelPages   = 8
	maxCodexModelEfforts = 32
	maxCodexCursorBytes  = 4096
)

type codexModelCatalog struct {
	account     string
	recommended string
	options     []RuntimeModelOption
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
	IsDefault     bool   `json:"isDefault"`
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
		raw, err := w.Call(ctx, codexModelList, params)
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
	option := RuntimeModelOption{Model: row.Model, DisplayName: publicOption(row.DisplayName), EffortLevels: row.levels()}
	if len(row.Efforts) > 0 && len(option.EffortLevels) == 0 {
		return
	}
	if slices.Contains(option.EffortLevels, row.DefaultEffort) {
		option.DefaultEffort = row.DefaultEffort
	}
	if row.IsDefault {
		c.recommended = option.Model
	}
	c.options = append(c.options, option)
}

func (row codexModel) levels() []string {
	var levels []string
	for _, level := range row.Efforts {
		if validCodexOption(level.Effort) && !slices.Contains(levels, level.Effort) {
			levels = append(levels, level.Effort)
		}
	}
	return levels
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
	if c == nil || model == "" {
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
	adapter      *CodexAppServerAdapter
	id           string
	plan         bool
	worker       *codexWorker
	epoch        uint64
	account      string
	checkAccount bool
	required     bool
	catalog      *codexModelCatalog
	model        string
	effort       string
}

func (a *CodexAppServerAdapter) SessionCapabilities(toolID, sid string) (Capabilities, bool) {
	a.mu.Lock()
	s := a.models[sid]
	if !a.SupportsTool(toolID) || s == nil || s.catalog == nil || !s.current() {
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
	s := &codexModelSession{worker: w, epoch: w.modelEpoch.Load(), adapter: a, id: p.sessionID}
	a.mu.Lock()
	previous := a.models[s.id]
	a.models[s.id] = s
	a.mu.Unlock()
	lookup, cancel := codexModelListBudget.bind(ctx)
	defer cancel()
	s.checkAccount = native || p.thread != nil || p.prediction != PredictionOff
	account, err := w.bindThreadAccount(lookup, p, s.checkAccount)
	var catalog *codexModelCatalog
	if err == nil && native && account != "" {
		catalog, err = s.modelsForAccount(lookup, account, s.initialRequest(previous, p))
	}
	a.mu.Lock()
	if !s.current() {
		a.mu.Unlock()
		return errCodexChanged
	}
	s.account, s.catalog = account, catalog
	s.inherit(previous, p)
	p.codex = s
	a.mu.Unlock()
	if err != nil {
		return err
	}
	if s.required && catalog == nil {
		return errCodexChanged
	}
	return catalog.checkSelection(resolveCodexWireModel(p.model), p.effort)
}

func (s *codexModelSession) current() bool {
	w := s.worker
	return s.adapter.models[s.id] == s && s.adapter.workers[w.key] == w && !w.Broken() && s.epoch == w.modelEpoch.Load() && (s.catalog == nil || w.models.Load() == s.catalog)
}

func (s *codexModelSession) inherit(previous *codexModelSession, p *parsedTurnRequest) {
	s.required = s.catalog != nil
	sameScope := previous != nil && previous.worker == s.worker && previous.account == s.account
	hot := sameScope && s.worker.cachedThreadID(p, s.account) != ""
	s.plan = p.thread != nil && p.thread.ThreadID != "" && !hot
	if !sameScope {
		return
	}
	s.required = s.required || previous.required
	if hot {
		s.model, s.effort, s.plan = previous.model, previous.effort, previous.plan
	}
}

func (s *codexModelSession) initialRequest(previous *codexModelSession, p *parsedTurnRequest) bool {
	return previous == nil && (p.thread == nil || p.thread.ThreadID == "") && s.epoch == 0 && s.worker.modelEpoch.Load() == 0
}

func (s *codexModelSession) readCatalog(ctx context.Context, account string, initial bool) (*codexModelCatalog, error) {
	w := s.worker
	catalog := w.listModels(ctx, account)
	observed := w.modelEpoch.Load()
	if !w.initialCatalog.Swap(false) || !initial || catalog == nil || observed != s.epoch+1 {
		return catalog, nil
	}
	if w.accountBinding(ctx) != account || !s.rebindInitialCatalog(observed) {
		return nil, errCodexChanged
	}
	catalog = w.listModels(ctx, account)
	if catalog == nil {
		return nil, errCodexChanged
	}
	return catalog, nil
}

func (s *codexModelSession) modelsForAccount(ctx context.Context, account string, initial bool) (*codexModelCatalog, error) {
	w := s.worker
	previous := w.models.Load()
	catalog, err := s.readCatalog(ctx, account, initial && previous == nil)
	if err != nil {
		return nil, err
	}
	epoch := s.epoch
	if catalog == nil {
		if previous == nil && epoch == w.modelEpoch.Load() {
			return nil, nil
		}
		w.models.CompareAndSwap(previous, nil)
		return nil, errCodexChanged
	}
	if w.accountBinding(ctx) != account || epoch != w.modelEpoch.Load() {
		return nil, errCodexChanged
	}
	if !reflect.DeepEqual(previous, catalog) {
		w.models.CompareAndSwap(previous, catalog)
	}
	current := w.models.Load()
	if !reflect.DeepEqual(current, catalog) || epoch != w.modelEpoch.Load() {
		return nil, errCodexChanged
	}
	return current, nil
}

func (s *codexModelSession) rebindInitialCatalog(epoch uint64) bool {
	s.adapter.mu.Lock()
	defer s.adapter.mu.Unlock()
	s.epoch = epoch
	return s.current()
}

var errCodexChanged = fmt.Errorf("%w: %w: the Codex account or model list changed, review your selection", ErrInvalidRequest, ErrSessionConfiguration)

func (w *codexWorker) invalidateModels() {
	w.modelEpoch.Add(1)
	w.models.Store(nil)
	w.stateMu.Lock()
	defer w.stateMu.Unlock()
	for _, turn := range w.turns {
		turn.queue.Push(codexQueuedEvent{envelope: agentio.Envelope{Method: codexAccountUpdated}}, false)
	}
}

func (a *CodexAppServerAdapter) confirmCodexSelection(turn *codexActiveTurn, p *parsedTurnRequest) {
	a.mu.Lock()
	s := a.models[turn.sessionID]
	if s == nil || s != p.codex || s.worker != turn.worker || a.active[turn.sessionID] != turn {
		a.mu.Unlock()
		return
	}
	s.model, s.effort = resolveCodexWireModel(p.model), p.effort
	s.plan = strings.EqualFold(p.collaborationMode, "plan")
	a.mu.Unlock()
	if s.catalog != nil {
		p.sink(p.baseEvent(EventCapabilitiesChanged))
	}
}

func (w *codexWorker) turnSelection(ctx context.Context, p *parsedTurnRequest) (string, string, error) {
	s := p.codex
	model, effort := resolveCodexWireModel(p.model), p.effort
	lookup, cancel := codexAccountBudget.bind(ctx)
	defer cancel()
	if model == "" || effort == "" {
		var err error
		model, effort, err = s.defaults(lookup, p, model, effort)
		if err != nil {
			return "", "", err
		}
	}
	if s.checkAccount && s.account != w.accountBinding(lookup) {
		return "", "", errCodexChanged
	}
	return model, effort, nil
}

func (s *codexModelSession) needsConfigDefaults(p *parsedTurnRequest, model, effort string) bool {
	if s.plan || strings.EqualFold(p.collaborationMode, "plan") || s.effort != "" {
		return true
	}
	return model == "" && (s.model != "" || effort != "")
}

func (s *codexModelSession) defaults(ctx context.Context, p *parsedTurnRequest, model, effort string) (string, string, error) {
	if s.catalog != nil && model != "" {
		return s.catalog.resolve(model, effort, "", "")
	}
	if !s.needsConfigDefaults(p, model, effort) {
		return model, effort, nil
	}
	var response struct {
		Config struct {
			Model  string `json:"model"`
			Effort string `json:"model_reasoning_effort"`
		} `json:"config"`
	}
	raw, err := s.worker.Call(ctx, codexConfigRead, map[string]any{"cwd": p.workDir, "includeLayers": false, "excludeOrigins": true})
	if err != nil || json.Unmarshal(raw, &response) != nil {
		return "", "", errCodexChanged
	}
	cfg := response.Config
	return s.catalog.resolve(model, effort, cfg.Model, cfg.Effort)
}

func (c *codexModelCatalog) resolve(model, effort, profile, level string) (string, string, error) {
	profile = resolveCodexWireModel(profile)
	if model == "" {
		model = profile
	}
	if c != nil && model == "" {
		model = c.recommended
	}
	if effort == "" {
		effort = level
	}
	if c != nil && effort == "" {
		option := c.find(model)
		if option == nil {
			return "", "", errCodexChanged
		}
		if len(option.EffortLevels) == 0 {
			return model, "", nil
		}
		effort = option.DefaultEffort
	}
	if !validCodexOption(model) || resolveCodexWireModel(model) == "" || !validCodexOption(effort) {
		return "", "", fmt.Errorf("%w: %w: choose an explicit Codex model and effort", ErrInvalidRequest, ErrSessionConfiguration)
	}
	return model, effort, c.checkSelection(model, effort)
}

func (p codexTurnStartParams) BeforeWrite() error {
	s := p.binding
	if s == nil {
		return errCodexChanged
	}
	s.adapter.mu.Lock()
	defer s.adapter.mu.Unlock()
	if !s.current() {
		return errCodexChanged
	}
	return nil
}
