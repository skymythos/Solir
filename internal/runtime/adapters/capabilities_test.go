package adapters

import (
	"errors"
	"testing"
)

func TestAgentCapabilityMatrix(t *testing.T) {
	r := NewRouter(nil)
	interactive := Capabilities{Streaming: Native, ToolEvents: Native, Interrupt: Native, Steer: Native, Approval: Native, UserInput: Native, Plan: Native, ImageInput: Native, LocalImageInput: Fallback, Resume: Native}
	codex := interactive
	codex.LocalImageInput = Native
	codex.Compact, codex.PersistentThreads, codex.Memory = Native, Native, Native
	codex.BackgroundProcesses, codex.ImageGeneration, codex.InteractiveApps = Native, Native, Native
	interactive.InteractiveApps = Native
	acp := interactive
	codex.PromptPrediction, interactive.PromptPrediction = Native, Native
	acp.PersistentThreads = Fallback
	interactive.PersistentThreads = Native
	acp.Steer, acp.ImageInput, acp.NegotiatesImageInput = Fallback, Fallback, true
	dsh := acp
	dsh.Plan, dsh.UserInput, dsh.InteractiveApps = Unsupported, Unsupported, Unsupported
	matrix := map[string]Capabilities{
		"codex": codex, "claude": interactive, "gemini": acp, "opencode": acp, "pi": acp, "agy": acp,
		"qwen": acp, "grok": acp, "dsh": dsh,
	}
	for id, want := range matrix {
		t.Run(id, func(t *testing.T) {
			a, ok := r.adapterForTool(id)
			if !ok || r.Capabilities(id) != want || capabilitiesForTool(a, id) != want {
				t.Fatalf("unexpected capabilities for %s: %+v", id, r.Capabilities(id))
			}
			if a.HasThread("missing") || r.CanCompact(id, "missing") {
				t.Fatal("unbound thread advertised")
			}
			if err := r.CompactThread(t.Context(), id, "missing"); !errors.Is(err, ErrSessionNotActive) {
				t.Fatalf("unexpected compact result: %v", err)
			}
			if want.Compact == Unsupported && !errors.Is(a.CompactThread(t.Context(), "missing"), ErrCompactNotSupported) {
				t.Fatal("compact contract drift")
			}
			if _, ok := a.(BackgroundProcessProvider); ok != (want.BackgroundProcesses == Native) {
				t.Fatal("process controller contract drift")
			}
		})
	}
	if r.Capabilities(" CODEX ") != codex || r.Capabilities("unknown") != (Capabilities{}) {
		t.Fatal("unsafe capability lookup")
	}
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}
	if r.Capabilities("codex") != (Capabilities{}) {
		t.Fatal("closed router advertises features")
	}
}

func TestAgentCapabilityFallback(t *testing.T) {
	for _, id := range []string{"gemini", "qwen", "grok", "dsh"} {
		t.Run(id, func(t *testing.T) {
			drv := newFakeDriver("acp_isolation")
			r := NewRouter(drv)
			t.Cleanup(func() {
				if err := r.Close(); err != nil {
					t.Error(err)
				}
			})
			req := TurnRequest{SessionID: "image-session", RunID: "run", ToolID: id, BinaryPath: "/bin/" + id, WorkDir: t.TempDir(), Prompt: "single",
				Images: []PromptImage{{MIME: "image/jpeg", Data: "/9j/2Q=="}}}
			count := 0
			sink := func(ev CanonicalEvent) {
				if ev.Kind == EventImageFallback && ev.RunID == "run" && ev.SessionID == req.SessionID {
					count++
				}
			}
			if _, err := r.RunTurn(t.Context(), req, sink); err != nil || count != 1 {
				t.Fatalf("expected one scoped image warning: count=%d err=%v", count, err)
			}
			req.PathOnlyImage = true
			if _, err := r.RunTurn(t.Context(), req, sink); err != nil || count != 2 {
				t.Fatalf("mixed attachments produced duplicate or missing warnings: count=%d err=%v", count, err)
			}
			req.Images = nil
			req.PathOnlyImage = false
			if _, err := r.RunTurn(t.Context(), req, sink); err != nil || count != 2 {
				t.Fatalf("plain text changed: count=%d err=%v", count, err)
			}
		})
	}
}
