package adapters

import "testing"

func TestCodexThreadMemory(t *testing.T) {
	driver := newFakeDriver("codex_appserver")
	a := NewCodexAppServerAdapter(driver)
	defer func() {
		if err := a.Close(); err != nil {
			t.Error(err)
		}
	}()
	r := &Router{adapters: []StructuredAdapter{a}}
	prefs := &MemoryPreferences{Use: true, Generate: false}
	if !prefs.config()["memories.use_memories"] || prefs.config()["memories.generate_memories"] {
		t.Fatal("wrong thread settings")
	}
	turn := TurnRequest{SessionID: "test", RunID: "test", ToolID: "codex", BinaryPath: "/bin/codex", WorkDir: t.TempDir(), Prompt: "quick:ready", Thread: &ThreadReference{}, MemoryPreferences: prefs}
	result, err := a.RunTurn(t.Context(), turn, nil)
	if err != nil || result.Thread == nil {
		t.Fatalf("start: %v %v", result, err)
	}
	if ok, err := r.SetMemoryMode(t.Context(), "test", ThreadReference{ThreadID: "stale"}, true); ok || err != nil {
		t.Fatal("wrote to the wrong native thread")
	}
	if ok, err := r.SetMemoryMode(t.Context(), "test", *result.Thread, true); !ok || err != nil {
		t.Fatalf("change mode: %v", err)
	}
	if got, err := r.ReadThreadMemory(t.Context(), "test", *result.Thread); err != nil || got != "test summary" {
		t.Fatalf("read: %v %v", got, err)
	}
	foreign := *result.Thread
	foreign.Account = "changed"
	if !r.HasThreadMemory("test", *result.Thread) || r.HasThreadMemory("test", foreign) || r.HasThreadMemory("missing", *result.Thread) {
		t.Fatal("incorrect memory availability")
	}
	if ok, err := r.SetMemoryMode(t.Context(), "test", foreign, true); ok || err == nil {
		t.Fatal("changed account accepted")
	}
	if summary, err := r.ReadThreadMemory(t.Context(), "test", foreign); summary != "" || err == nil {
		t.Fatal("cross-account summary")
	}
	worker := a.memoryWorker("test", result.Thread.ThreadID)
	if worker == nil {
		t.Fatal("missing worker for the original memory thread")
	}
	worker.stateMu.Lock()
	owner := worker.owners["test"]
	owner.account = foreign.Account
	worker.owners["test"] = owner
	worker.stateMu.Unlock()
	if summary, err := r.ReadThreadMemory(t.Context(), "test", foreign); summary != "" || err == nil {
		t.Fatal("stale cached account")
	}
	inherited := &MemoryPreferences{InheritUse: true, Generate: true}
	if _, ok := inherited.config()["memories.use_memories"]; ok {
		t.Fatal("overrode locked memory preference")
	}
}
