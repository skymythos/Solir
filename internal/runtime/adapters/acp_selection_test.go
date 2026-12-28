package adapters

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func selectionProvider(t *testing.T, tool, scenario string, prompts int) (*Router, TurnRequest) {
	t.Helper()
	log := filepath.Join(t.TempDir(), "prompts")
	if err := os.WriteFile(log, []byte("0"), 0o600); err != nil {
		t.Fatal(err)
	}
	d := newFakeDriver("acp_provider")
	d.extraEnv = map[string]string{"SOLIR_MOCK_SELECTION": scenario, "SOLIR_MOCK_COUNTER_FILE": log}
	r := NewRouter(d)
	t.Cleanup(func() {
		if err := r.Close(); err != nil {
			t.Error(err)
		}
		if scenario == "warm" && d.prepareCount() != 1 {
			t.Errorf("expected one worker, got %d", d.prepareCount())
		}
		if count, err := os.ReadFile(log); err != nil || string(count) != strconv.Itoa(prompts) {
			t.Errorf("wanted %d prompts, got %s (%v)", prompts, count, err)
		}
	})
	return r, providerRequest(t, tool)
}

func TestACPSelectionRechecksProviderUpdateBeforePrompt(t *testing.T) {
	r, req := selectionProvider(t, "agy", "late", 0)
	adapter, _ := r.adapterForTool(req.ToolID)
	pool := adapter.(*ACPPool)
	var updated bool
	_, err := r.RunTurn(t.Context(), req, func(event CanonicalEvent) {
		if event.Kind != EventCapabilitiesChanged {
			return
		}
		pool.mu.Lock()
		defer pool.mu.Unlock()
		for _, w := range pool.workers {
			updated = w.applySessionUpdate("bound", []byte(`{"update":{"sessionUpdate":"config_option_update","configOptions":[{"id":"model","currentValue":"fast"},{"id":"thought_level","currentValue":"high"}]}}`))
		}
	})
	if !updated || !errors.Is(err, ErrSessionConfiguration) {
		t.Fatalf("stale configuration updated=%t, err=%v", updated, err)
	}
}

func TestACPSelectionRejectsDriftAndUnsupportedEffort(t *testing.T) {
	for _, tool := range []string{"agy", "gemini", "opencode", "pi", "qwen", "grok", "dsh"} {
		t.Run(tool, func(t *testing.T) {
			r, req := selectionProvider(t, tool, "drift", 0)
			for _, effort := range []string{"xhigh", "max", "missing", "high"} {
				req.Effort, req.RunID = effort, effort
				if _, err := r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
					t.Fatalf("accepted %s or failed for another reason: %v", effort, err)
				}
			}
		})
	}
}

func TestACPSelectionRestoresEffort(t *testing.T) {
	for _, tool := range []string{"agy", "qwen"} {
		t.Run(tool, func(t *testing.T) {
			r, req := selectionProvider(t, tool, "warm", 3)
			for i, effort := range []string{"high", "high", ""} {
				req.RunID, req.Effort = strconv.Itoa(i), effort
				res, err := r.RunTurn(t.Context(), req, nil)
				want := firstNonEmpty(effort, "low")
				if err != nil || res.Thread == nil || res.Text != "pro/"+want {
					t.Fatalf("turn %d expected pro/%s, got %+v (%v)", i, want, res, err)
				}
				req.Thread = res.Thread
				caps, ok := r.SessionCapabilities(tool, req.SessionID)
				if !ok || caps.Options == nil || caps.Options.CurrentEffort != want {
					t.Fatalf("incorrect options %+v", caps.Options)
				}
			}
			req.RunID, req.Effort = "unsupported", "xhigh"
			if _, err := r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
				t.Fatalf("expected refusal without a fourth prompt, got %v", err)
			}
		})
	}
}

func TestACPSelectionDirectAndReportedModels(t *testing.T) {
	r, req := selectionProvider(t, "agy", "direct", 1)
	req.Effort = ""
	res, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || res.Model != "pro" || res.Text != "pro/" || res.Thread == nil {
		t.Fatalf("direct model request %+v (%v)", res, err)
	}
	req.Thread, req.RunID, req.Model = res.Thread, "switch", "fast"
	if _, err := r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
		t.Fatalf("switched an unconfigurable model: %v", err)
	}
	r, req = selectionProvider(t, "gemini", "misreport", 1)
	if _, err := r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
		t.Fatalf("accepted a different reported model: %v", err)
	}
}

func TestACPSelectionCannotInventDefaultEffort(t *testing.T) {
	r, req := selectionProvider(t, "agy", "unknown", 1)
	res, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || res.Thread == nil || res.Text != "pro/high" {
		t.Fatalf("explicit effort %+v (%v)", res, err)
	}
	req.Thread, req.RunID, req.Effort = res.Thread, "reset", ""
	if _, err := r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
		t.Fatalf("unknown default reused previous effort: %v", err)
	}
}
