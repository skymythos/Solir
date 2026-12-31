package adapters

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

func TestCodexModelResetsAndPlan(t *testing.T) {
	for _, tc := range []struct{ mode, model, effort, plan, want string }{
		{"", "auto", "", "", "2/4/beta/xhigh"},
		{"", "", "", "plan", "2/4/beta/xhigh/plan"},
		{"recommend", "auto", "", "", "2/4/alpha/low"},
		{"auto-config", "auto", "", "", "2/4/alpha/low"},
		{"", "alpha", "", "", "2/4/alpha/low"},
		{"", "beta", "high", "plan", "2/4/beta/high/plan"},
		{"fixed", "fixed", "", "", "2/4/fixed//default"},
		{"fixed", "fixed", "", "plan", "2/4/fixed//plan"},
		{"fixed", "fixed", "low", "", ""},
		{"obsolete", "auto", "", "", ""},
		{"", "beta", "", "", ""},
	} {
		t.Run(tc.mode+"/"+tc.model+"/"+tc.effort+"/"+tc.plan, func(t *testing.T) {
			r, driver, req := modelTestRouter(t)
			req.Env = map[string]string{"SOLIR_MOCK_CATALOG": tc.mode}
			first, err := r.RunTurn(t.Context(), req, nil)
			if err != nil || first.Thread == nil {
				t.Fatalf("initial turn: %v", err)
			}
			req.Model, req.Effort, req.CollaborationMode, req.Thread, req.RunID = tc.model, tc.effort, tc.plan, first.Thread, "reset"
			got, err := r.RunTurn(t.Context(), req, nil)
			if tc.want == "" {
				if !errors.Is(err, ErrSessionConfiguration) || got.Text != "" {
					t.Fatalf("unresolved reset reached the provider: %v %v", got, err)
				}
				return
			}
			if err != nil || got.Text != tc.want || driver.prepareCount() != 1 || got.Thread == nil || got.Thread.ThreadID != first.Thread.ThreadID {
				t.Fatalf("wanted %s in the same thread: %v %v", tc.want, got, err)
			}
		})
	}
}

func TestCodexModelPlanExitAndColdResume(t *testing.T) {
	r, _, req := modelTestRouter(t)
	req.CollaborationMode = "plan"
	planned, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || planned.Text != "1/2/alpha/low/plan" || planned.Thread == nil {
		t.Fatalf("plan: %v %v", planned, err)
	}
	req.CollaborationMode, req.Model, req.Effort, req.Thread, req.RunID = "default", "auto", "", planned.Thread, "normal"
	plain, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || plain.Text != "2/4/beta/xhigh/default" {
		t.Fatalf("previous plan persisted: %v %v", plain, err)
	}
	for _, fork := range []bool{false, true} {
		cold, _, fresh := modelTestRouter(t)
		ref := *planned.Thread
		ref.Fork = fork
		fresh.Thread, fresh.Model, fresh.Effort = &ref, "auto", ""
		res, err := cold.RunTurn(t.Context(), fresh, nil)
		if err != nil || res.Text != "1/2/beta/xhigh/default" {
			t.Fatalf("resumed plan with fork=%t: %v %v", fork, res, err)
		}
	}
}

func TestCodexModelCatalogRecheck(t *testing.T) {
	for _, mode := range []string{"silent", "notify", "lost"} {
		t.Run(mode, func(t *testing.T) {
			r, driver, req := modelTestRouter(t)
			kind := "removed"
			if mode == "lost" {
				kind = mode
			}
			req.Env = map[string]string{"SOLIR_MOCK_CATALOG": kind}
			first, err := r.RunTurn(t.Context(), req, nil)
			if err != nil || first.Thread == nil {
				t.Fatal("missing first turn", err)
			}
			if mode != "silent" {
				impl, _ := r.adapterForTool("codex")
				worker, _ := impl.(*CodexAppServerAdapter).lookupThreadWorker(req.SessionID)
				worker.dispatchLine([]byte(`{"method":"model/list/changed","params":{}}`))
				if _, ok := r.SessionCapabilities("codex", req.SessionID); ok {
					t.Fatal("expired choices still visible")
				}
			}
			req.Thread, req.RunID = first.Thread, "stale"
			if _, err := r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
				t.Fatalf("stale suggestion accepted: %v", err)
			}
			caps, ok := r.SessionCapabilities("codex", req.SessionID)
			if mode == "lost" {
				if ok {
					t.Fatal("unavailable catalog retained")
				}
				if _, err := r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) {
					t.Fatalf("reused stale selection: %v", err)
				}
				return
			}
			if !ok || !slices.Equal(caps.Options.Models, []string{"gamma"}) {
				t.Fatalf("missing first-page refresh: %+v", caps)
			}
			req.Model, req.Effort, req.RunID = "gamma", "medium", "reviewed"
			next, err := r.RunTurn(t.Context(), req, nil)
			if err != nil || next.Text != "2/4/gamma/medium" || driver.prepareCount() != 1 {
				t.Fatalf("unexpected prompt count or selection: %+v %v", next, err)
			}
		})
	}
}

func TestCodexModelInvalidationBeforeDispatch(t *testing.T) {
	initial, _, base := modelTestRouter(t)
	first, err := initial.RunTurn(t.Context(), base, nil)
	if err != nil || first.Thread == nil {
		t.Fatal("initial turn", err)
	}
	for _, stage := range []string{"accountSession/list", "model/list", "thread/start", "thread/resume", "thread/fork", "silent-switch", "silent-login"} {
		t.Run(stage, func(t *testing.T) {
			r, _, req := modelTestRouter(t)
			path := filepath.Join(t.TempDir(), "attempt")
			mode := "notify-" + stage
			if stage == "silent-login" {
				req.Thread = nil
			}
			if stage == "silent-switch" || stage == "silent-login" {
				mode = stage
			}
			req.Env = map[string]string{"SOLIR_MOCK_CATALOG": mode, "SOLIR_TURN_ATTEMPT": path}
			if stage == "thread/resume" || stage == "thread/fork" {
				ref := *first.Thread
				ref.Fork = stage == "thread/fork"
				req.Thread = &ref
			}
			if _, err := r.RunTurn(t.Context(), req, nil); !errors.Is(err, ErrSessionConfiguration) || !errors.Is(err, ErrInvalidRequest) {
				t.Fatalf("expected non-retryable failure, got %v", err)
			}
			if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("a turn was dispatched after invalidation", err)
			}
			if _, ok := r.SessionCapabilities("codex", req.SessionID); ok {
				t.Fatal("stale capabilities after invalidation")
			}
		})
	}
}

func TestCodexModelClearPreviousOverride(t *testing.T) {
	r, _, req := modelTestRouter(t)
	req.Model, req.Effort = "beta", "high"
	first, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || first.Text != "1/2/beta/high" {
		t.Fatalf("override: %v %v", first, err)
	}
	req.Model, req.Effort, req.Thread, req.RunID = "alpha", "", first.Thread, "change"
	second, err := r.RunTurn(t.Context(), req, nil)
	if err != nil || second.Text != "2/4/alpha/low" {
		t.Fatalf("override persisted across models: %v %v", second, err)
	}
}

func TestCodexModelWriteGuard(t *testing.T) {
	var out bytes.Buffer
	var mu sync.Mutex
	w := &codexWorker{Client: agentio.NewClient("codex", nil)}
	a := NewCodexAppServerAdapter(nil)
	s := &codexModelSession{adapter: a, worker: w, epoch: w.modelEpoch.Load(), id: "test"}
	a.workers[w.key] = w
	a.models[s.id] = s
	params := codexTurnStartParams{binding: s, ThreadID: "ready"}
	w.dispatchLine([]byte(`{"method":"account/updated","params":{}}`))
	if err := agentio.WriteJSONLine(&out, &mu, agentio.Request{Method: codexTurnStart, Params: params}); !errors.Is(err, ErrSessionConfiguration) || out.Len() != 0 {
		t.Fatalf("stale request wrote %d bytes: %v", out.Len(), err)
	}
}

func TestCodexAutomaticContinuationAndDefaultEffort(t *testing.T) {
	for _, tc := range []struct {
		name, mode, wantFirst, wantSecond string
	}{
		{"catalog-unavailable-empty-config", "unavailable-empty", "1/1//", "2/2//"},
		{"catalog-present-empty-config", "recommend", "1/2//", "2/4//"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, driver, req := modelTestRouter(t)
			req.Model, req.Effort = "auto", ""
			req.Env = map[string]string{"SOLIR_MOCK_CATALOG": tc.mode}
			first, err := r.RunTurn(t.Context(), req, nil)
			if err != nil || first.Text != tc.wantFirst || first.Thread == nil {
				t.Fatalf("first auto turn: %+v %v", first, err)
			}
			req.Thread, req.RunID = first.Thread, "second"
			second, err := r.RunTurn(t.Context(), req, nil)
			if err != nil || second.Text != tc.wantSecond || second.Thread == nil || second.Thread.ThreadID != first.Thread.ThreadID || driver.prepareCount() != 1 {
				t.Fatalf("second auto turn: %+v %v", second, err)
			}
		})
	}

	t.Run("same-worker-fork-resets-sticky-plan", func(t *testing.T) {
		r, _, req := modelTestRouter(t)
		req.CollaborationMode = "plan"
		first, err := r.RunTurn(t.Context(), req, nil)
		if err != nil || first.Thread == nil {
			t.Fatalf("plan turn: %+v %v", first, err)
		}
		req.CollaborationMode, req.Model, req.Effort, req.Thread, req.RunID = "default", "auto", "", first.Thread, "two"
		if _, err = r.RunTurn(t.Context(), req, nil); err != nil {
			t.Fatalf("exit plan: %v", err)
		}
		forkRef := *first.Thread
		forkRef.Fork = true
		req.Thread, req.RunID = &forkRef, "three"
		forked, err := r.RunTurn(t.Context(), req, nil)
		if err != nil || forked.Text != "3/6/beta/xhigh/default" {
			t.Fatalf("forked plan reset: %+v %v", forked, err)
		}
	})

	t.Run("routed-explicit-model-keeps-default-effort", func(t *testing.T) {
		r, _, req := modelTestRouter(t)
		req.Thread = nil
		req.Env = map[string]string{"SOLIR_MOCK_CATALOG": "unavailable-empty", "SOLIR_MAAS_API_KEY": "fixture"}
		req.Model, req.Effort = "provider-a", ""
		first, err := r.RunTurn(t.Context(), req, nil)
		if err != nil || first.Text != "1/0/provider-a/" {
			t.Fatalf("first routed turn: %+v %v", first, err)
		}
		req.Model, req.RunID = "provider-b", "two"
		second, err := r.RunTurn(t.Context(), req, nil)
		if err != nil || second.Text != "2/0/provider-b/" {
			t.Fatalf("second routed turn: %+v %v", second, err)
		}
	})
}
