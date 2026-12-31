package adapters

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

const maxOptionBytes = 160

func usesStandardACPOptions(toolID string) bool {
	return toolID == "qwen" || toolID == "grok" || toolID == "dsh"
}

func optionCategory(o acpConfigOption) string {
	switch firstNonEmpty(o.Category, o.ID) {
	case "model":
		return "model"
	case "mode":
		return "mode"
	case "thought_level", "reasoning_effort", "reasoningEffort", "effort":
		return "thought_level"
	}
	return ""
}

func (m *acpSessionMeta) replaceOptions(options []acpConfigOption) {
	m.configOptionsByID = make(map[string]acpConfigOption)
	m.availableModes, m.currentMode, m.currentModel, m.currentEffort = m.legacyModes, m.legacyMode, m.legacyModel, ""
	for _, opt := range options {
		key := optionCategory(opt)
		if key == "" || opt.ID == "" {
			continue
		}
		var values []acpConfigOptionValue
		for _, v := range opt.Options {
			if v.Value != "" {
				values = append(values, v)
				continue
			}
			values = append(values, v.Options...)
		}
		opt.Options = values
		if key == "model" && m.toolID == "dsh" {
			opt = m.dshModelOption(opt)
		}
		m.configOptionsByID[key] = opt
		switch key {
		case "mode":
			m.currentMode = opt.CurrentValue
			m.availableModes = nil
			for _, v := range values {
				m.availableModes = append(m.availableModes, v.Value)
			}
		case "model":
			m.currentModel = opt.CurrentValue
		case "thought_level":
			m.currentEffort = opt.CurrentValue
		}
	}
}

func (m *acpSessionMeta) current(key string) string {
	switch key {
	case "mode":
		return m.currentMode
	case "model":
		return m.currentModel
	default:
		return m.currentEffort
	}
}

func (m *acpSessionMeta) selectOption(ctx context.Context, w *acpWorker, key, value string) error {
	if value == "" || m.current(key) == value {
		return nil
	}
	opt, ok := m.configOptionsByID[key]
	if !ok {
		return m.setLegacy(ctx, w, key, value)
	}
	i := slices.IndexFunc(opt.Options, func(x acpConfigOptionValue) bool { return x.Value == value })
	wire := value
	if i >= 0 {
		wire = firstNonEmpty(opt.Options[i].wireValue, value)
	} else if len(opt.Options) > 0 || m.toolID == "dsh" {
		return errors.New("unsupported ACP " + key)
	}
	raw, err := w.Call(ctx, acpMethodSessionSetConfigOption, map[string]string{"sessionId": m.acpSessionID, "configId": opt.ID, "value": wire})
	if err != nil {
		return errors.New("agent rejected " + key)
	}
	return m.applyOptionReply(raw, key, value)
}

func (m *acpSessionMeta) applyOptionReply(raw json.RawMessage, key, value string) error {
	var reply struct {
		Options []acpConfigOption `json:"configOptions"`
	}
	if json.Unmarshal(raw, &reply) != nil {
		return errors.New("invalid configuration response")
	}
	if reply.Options == nil && usesStandardACPOptions(m.toolID) {
		return errors.New("agent did not confirm " + key)
	}
	if reply.Options != nil {
		m.replaceOptions(reply.Options)
		if m.current(key) != value {
			return errors.New("agent did not apply " + key)
		}
		return nil
	}
	switch key {
	case "mode":
		m.currentMode = value
	case "model":
		m.currentModel = value
	case "thought_level":
		m.currentEffort = value
	}
	return nil
}

func (m *acpSessionMeta) setLegacy(ctx context.Context, w *acpWorker, key, value string) error {
	if key == "model" && !m.hasModels {
		return errors.New("agent did not advertise model selection")
	}
	if key != "mode" && key != "model" {
		return errors.New("unsupported ACP option")
	}
	_, err := w.Call(ctx, acpSetOptionPrefix+key, map[string]string{"sessionId": m.acpSessionID, key + "Id": value})
	if err != nil {
		return errors.New("agent rejected " + key)
	}
	if key == "mode" {
		m.legacyMode, m.currentMode = value, value
		return nil
	}
	m.legacyModel, m.currentModel = value, value
	return nil
}

func (m *acpSessionMeta) configure(ctx context.Context, w *acpWorker, p *parsedTurnRequest) error {
	if m.toolID == "dsh" && !m.hasDSHRoute() {
		return errors.New("DeepSeek Harness did not confirm the configured model route")
	}
	if !isAutoOrEmptyModel(p.model) && p.model != m.currentModel {
		if err := m.selectOption(ctx, w, "model", p.model); err != nil {
			return err
		}
		m.restoreEffort = nil
	}
	effort, err := m.targetEffort(p.effort)
	if err != nil {
		return err
	}
	if err := m.selectOption(ctx, w, "thought_level", effort); err != nil {
		return err
	}
	mode := resolveACPTargetMode(p, m.currentMode, m.availableModes)
	if err := m.selectOption(ctx, w, "mode", mode); err != nil {
		return err
	}
	return m.confirmTurnOptions(p, effort)
}

func (m *acpSessionMeta) confirmTurnOptions(p *parsedTurnRequest, effort string) error {
	if strings.EqualFold(p.collaborationMode, "plan") != strings.EqualFold(m.currentMode, "plan") {
		return errors.New("the agent could not switch plan mode")
	}
	if m.toolID == "dsh" && !m.hasDSHRoute() {
		return errors.New("DeepSeek Harness lost its model route")
	}
	if !isAutoOrEmptyModel(p.model) && m.currentModel != p.model || effort != "" && m.currentEffort != effort {
		return errors.New("agent changed the selected model or effort")
	}
	return m.confirmPermissionMode(p.permissionMode)
}

func (m *acpSessionMeta) confirmPermissionMode(permissionMode string) error {
	if m.toolID == "agy" {
		switch strings.ToLower(m.currentMode) {
		case "", "default", "ask", "plan":
			return nil
		}
		return errors.New("could not confirm host-controlled permissions for Antigravity")
	}
	if !usesStandardACPOptions(m.toolID) {
		return nil
	}
	switch strings.ToLower(m.currentMode) {
	case "yolo", "bypasspermissions", "acceptedits":
		return errors.New("the agent requires broader permissions")
	case "auto":
		if !strings.EqualFold(permissionMode, "auto") {
			return errors.New("the agent could not disable automatic approval")
		}
	}
	return nil
}

func (m *acpSessionMeta) sameSelection(other *acpSessionMeta) bool {
	return m != nil && m.generation == other.generation && m.currentModel == other.currentModel && m.currentMode == other.currentMode && m.currentEffort == other.currentEffort
}

func (w *acpWorker) configureSessionOptions(ctx context.Context, old *acpSessionMeta, p *parsedTurnRequest) (*acpSessionMeta, error) {
	cfg, cancel := acpConfigBudget.bind(ctx)
	defer cancel()
	next := *old
	if err := next.configure(cfg, w, p); err != nil {
		return nil, err
	}
	w.routeMu.Lock()
	defer w.routeMu.Unlock()
	live := w.sessionMeta[p.sessionID]
	if live != old {
		if live == nil || !live.sameSelection(&next) {
			return nil, errors.New("agent settings changed during configuration")
		}
		restore := next.restoreEffort
		next = *live
		next.restoreEffort = restore
	}
	w.sessionMeta[p.sessionID] = &next
	return &next, nil
}

func (w *acpWorker) markPrompted(sid string, meta *acpSessionMeta) bool {
	w.routeMu.Lock()
	defer w.routeMu.Unlock()
	if m := w.sessionMeta[sid]; m != nil && m.generation == meta.generation && m.acpSessionID == meta.acpSessionID {
		next := *m
		next.prompted = true
		w.sessionMeta[sid] = &next
		return true
	}
	return false
}

func (w *acpWorker) applySessionUpdate(id string, params json.RawMessage) bool {
	if !bytes.Contains(params, []byte("config_option")) && !bytes.Contains(params, []byte("current_mode_update")) {
		return false
	}
	var p struct {
		Update struct {
			Kind    string            `json:"sessionUpdate"`
			Options []acpConfigOption `json:"configOptions"`
			Mode    string            `json:"currentModeId"`
		} `json:"update"`
	}
	if json.Unmarshal(params, &p) != nil {
		return false
	}
	u := p.Update
	if u.Kind != "config_option_update" && u.Kind != "config_options_update" && u.Kind != "current_mode_update" {
		return false
	}
	w.routeMu.Lock()
	defer w.routeMu.Unlock()
	for sid, m := range w.sessionMeta {
		if m.acpSessionID != id {
			continue
		}
		next := *m
		if u.Kind == "current_mode_update" && u.Mode != "" {
			next.currentMode, next.legacyMode = u.Mode, u.Mode
		}
		if u.Options != nil {
			next.replaceOptions(u.Options)
		}
		w.sessionMeta[sid] = &next
		break
	}
	return true
}

func (p *ACPPool) SessionCapabilities(toolID, sid string) (Capabilities, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for k, w := range p.workers {
		if k.toolID != toolID || w.Broken() {
			continue
		}
		m := w.sessionSnapshot(sid)
		if m == nil {
			continue
		}
		c := p.ToolCapabilities(toolID)
		c.NegotiatesImageInput = false
		c.Options = m.publicOptions()
		if w.caps.supportsImagePrompt {
			c.ImageInput = Native
		}
		if !slices.ContainsFunc(m.availableModes, func(mode string) bool { return strings.EqualFold(mode, "plan") }) && !strings.EqualFold(m.currentMode, "plan") {
			c.Plan = Unsupported
		}
		if w.caps.restoreMethod != "" && m.account != "" {
			c.PersistentThreads = Native
		}
		return c, true
	}
	return Capabilities{}, false
}

func (m *acpSessionMeta) publicOptions() *SessionOptions {
	models := m.legacyModels
	if opt, ok := m.configOptionsByID["model"]; ok {
		models = opt.Options
	}
	return &SessionOptions{
		Models: optionValues(models), EffortLevels: optionValues(m.configOptionsByID["thought_level"].Options),
		CurrentModel: publicOption(m.currentModel), CurrentEffort: publicOption(m.currentEffort),
	}
}

func publicOption(value string) string {
	if len(value) > maxOptionBytes || strings.HasPrefix(value, "-") || strings.ContainsAny(value, "\r\n\t\x00") {
		return ""
	}
	return value
}

func optionValues(options []acpConfigOptionValue) []string {
	var out []string
	for _, v := range options {
		if value := publicOption(v.Value); value != "" && !slices.Contains(out, value) {
			out = append(out, value)
		}
		if len(out) == 128 {
			break
		}
	}
	return out
}
