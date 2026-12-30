package adapters

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
)

type codexContinueParams struct {
	codexThreadStartParams
	ThreadID         string         `json:"threadId"`
	ExcludeTurns     bool           `json:"excludeTurns"`
	LastTurnID       string         `json:"lastTurnId,omitempty"`
	InitialTurnsPage *codexTurnPage `json:"initialTurnsPage,omitempty"`
}

type codexTurnPage struct {
	Limit         int    `json:"limit"`
	SortDirection string `json:"sortDirection"`
	ItemsView     string `json:"itemsView"`
}

type codexHistoryTurn struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

type codexTurns struct {
	Data []codexHistoryTurn `json:"data"`
}

func (w *codexWorker) accountBinding(ctx context.Context) string {
	account := w.readAccountBinding(ctx)
	if catalog := w.models.Load(); catalog != nil && catalog.account != account {
		w.models.CompareAndSwap(catalog, nil)
	}
	return account
}

func (w *codexWorker) readAccountBinding(ctx context.Context) string {
	lookup, cancel := codexControlBudget.bind(ctx)
	defer cancel()
	raw, err := w.call(lookup, codexAccountSessionList, map[string]bool{"refreshWorkspaceMetadata": false})
	if err != nil {
		return ""
	}
	var info struct {
		Active   string `json:"activeSessionId"`
		Sessions []struct {
			ID        string `json:"sessionId"`
			Active    bool   `json:"isActive"`
			User      string `json:"userId"`
			Workspace string `json:"selectedWorkspaceAccountId"`
		} `json:"sessions"`
	}
	if json.Unmarshal(raw, &info) != nil || info.Active == "" {
		return ""
	}
	for _, item := range info.Sessions {
		if item.ID == info.Active && item.Active && item.User != "" && item.Workspace != "" {
			return fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "%q", []string{item.ID, item.User, item.Workspace})))
		}
	}
	return ""
}

func (w *codexWorker) bindThreadAccount(ctx context.Context, p *parsedTurnRequest, check bool) (string, error) {
	if !check {
		return "", nil
	}
	account := w.accountBinding(ctx)
	if old := w.threadOwner(p.sessionID).account; old != "" && old != account {
		return "", errCodexChanged
	}
	if p.thread != nil {
		ref := *p.thread
		if ref.Account != "" && account != ref.Account {
			return "", fmt.Errorf("%w: the original Codex account and workspace could not be verified", errCodexChanged)
		}
		ref.Account = account
		p.thread = &ref
	}
	return account, nil
}

func (w *codexWorker) cachedThreadID(p *parsedTurnRequest, account string) string {
	w.stateMu.Lock()
	cached := w.threads[p.sessionID]
	if w.owners[p.sessionID].account != account {
		cached = ""
	}
	w.stateMu.Unlock()
	if ref := p.thread; ref != nil && (ref.ThreadID != cached || ref.Fork) {
		return ""
	}
	return cached
}

func (w *codexWorker) ensureThread(ctx context.Context, parsed *parsedTurnRequest) (string, error) {
	if cached := w.cachedThreadID(parsed, parsed.codex.account); cached != "" {
		parsed.useCurrentPrompt()
		return cached, nil
	}
	params := codexThreadStartParams{
		Config: parsed.memoryPreferences.config(),
		Cwd:    parsed.workDir, Model: resolveCodexWireModel(parsed.model),
		DeveloperInstructions: parsed.systemPrompt, ApprovalPolicy: resolveCodexApprovalPolicy(parsed.approvalPolicy),
		ApprovalsReviewer: "user", Sandbox: resolveCodexSandboxMode(parsed.sandboxMode, parsed.readOnly),
	}
	id, err := w.openCodexThread(ctx, parsed, params)
	if err != nil {
		return "", err
	}
	if parsed.memoryPreferences != nil && parsed.thread != nil && parsed.thread.ThreadID != "" {
		if err = w.setMemoryMode(ctx, id, parsed.memoryPreferences.Generate); err != nil {
			return "", err
		}
	}
	w.stateMu.Lock()
	w.threads[parsed.sessionID] = id
	w.rememberOwner(parsed, id, parsed.codex.account)
	w.stateMu.Unlock()
	return id, nil
}

func (p *parsedTurnRequest) useCurrentPrompt() {
	if p.resumePrompt != "" {
		p.prompt = p.resumePrompt
	}
}

func (w *codexWorker) openCodexThread(ctx context.Context, parsed *parsedTurnRequest, params codexThreadStartParams) (string, error) {
	ref := parsed.thread
	if ref != nil && ref.ThreadID != "" {
		if ref.Account == "" || ref.TurnID == "" {
			return "", errors.New("unverified Codex thread")
		}
		id, err := w.continueCodexThread(ctx, *ref, params)
		if err != nil {
			return "", err
		}
		parsed.useCurrentPrompt()
		return id, nil
	}
	params.RawEvents = parsed.generatedImageHome != ""
	raw, err := w.call(ctx, codexThreadStart, params)
	if err != nil {
		return "", fmt.Errorf("codex thread/start: %w", err)
	}
	threadID := parseCodexThreadID(raw)
	if threadID == "" {
		return "", errors.New("codex thread/start returned empty thread id")
	}
	return threadID, nil
}

func (w *codexWorker) continueCodexThread(ctx context.Context, ref ThreadReference, start codexThreadStartParams) (string, error) {
	p := codexContinueParams{codexThreadStartParams: start, ThreadID: ref.ThreadID, ExcludeTurns: true}
	method := codexThreadResume
	if ref.Fork {
		p.LastTurnID = ref.TurnID
		method = codexThreadFork
	} else {
		p.InitialTurnsPage = &codexTurnPage{Limit: 1, SortDirection: "desc", ItemsView: "notLoaded"}
	}
	raw, err := w.call(ctx, method, p)
	if err != nil {
		return "", fmt.Errorf("codex %s: %w", method, err)
	}
	id := parseCodexThreadID(raw)
	if id == "" || (id == ref.ThreadID) == ref.Fork {
		return "", errors.New("unexpected native thread identity")
	}
	if err := w.checkNativeTip(ctx, raw, id, ref.TurnID); err != nil {
		return "", err
	}
	return id, nil
}

func (w *codexWorker) checkNativeTip(ctx context.Context, raw json.RawMessage, id, want string) error {
	var result struct {
		Page *codexTurns `json:"initialTurnsPage"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return err
	}
	if result.Page == nil {
		resp, err := w.call(ctx, codexThreadTurnsList, map[string]any{"threadId": id, "limit": 1, "sortDirection": "desc", "itemsView": "notLoaded"})
		if err != nil {
			return fmt.Errorf("codex thread/turns/list: %w", err)
		}
		if err := json.Unmarshal(resp, &result.Page); err != nil {
			return err
		}
	}
	if result.Page == nil || len(result.Page.Data) != 1 || result.Page.Data[0].ID != want || result.Page.Data[0].Status != toolStatusCompleted {
		return errors.New("native history no longer matches this conversation")
	}
	return nil
}
