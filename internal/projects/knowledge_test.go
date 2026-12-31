package projects

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestProjectMemoryRevisionAndConcurrentAppend(t *testing.T) {
	tmp := t.TempDir()
	mgr := NewManager(filepath.Join(tmp, "solir-home"), nil)

	emptySnap, err := mgr.ReadProjectMemory("proj-mem")
	if err != nil {
		t.Fatalf("ReadProjectMemory empty failed: %v", err)
	}
	if emptySnap.Content != "" || emptySnap.Revision != "" {
		t.Fatalf("expected empty snapshot, got %+v", emptySnap)
	}

	first, err := mgr.WriteProjectMemory("proj-mem", "# Architecture\n", "")
	if err != nil {
		t.Fatalf("WriteProjectMemory failed: %v", err)
	}
	if first.Revision == "" || !strings.Contains(first.Content, "Architecture") {
		t.Fatalf("unexpected first snapshot: %+v", first)
	}

	second, err := mgr.WriteProjectMemory("proj-mem", "# Architecture\nv2\n", first.Revision)
	if err != nil {
		t.Fatalf("WriteProjectMemory with valid revision failed: %v", err)
	}
	if _, err := mgr.WriteProjectMemory("proj-mem", "stale", first.Revision); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("expected ErrRevisionConflict, got %v (second rev=%s)", err, second.Revision)
	}

	var wg sync.WaitGroup
	errCh := make(chan error, 8)
	for i := range 8 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, appendErr := mgr.AppendProjectMemory("proj-mem", fmt.Sprintf("finding-%d", idx), fmt.Sprintf("Thread-%d", idx))
			if appendErr != nil {
				errCh <- appendErr
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for appendErr := range errCh {
		t.Fatalf("concurrent AppendProjectMemory failed: %v", appendErr)
	}

	finalSnap, err := mgr.ReadProjectMemory("proj-mem")
	if err != nil {
		t.Fatalf("ReadProjectMemory final failed: %v", err)
	}
	for i := range 8 {
		want := fmt.Sprintf("finding-%d", i)
		if !strings.Contains(finalSnap.Content, want) {
			t.Fatalf("expected %q in final memory, got:\n%s", want, finalSnap.Content)
		}
	}
}

func TestProjectArtifactsLifecycleAndTraversalGuard(t *testing.T) {
	tmp := t.TempDir()
	mgr := NewManager(filepath.Join(tmp, "solir-home"), nil)

	if _, err := mgr.WriteProjectArtifact("proj-art", "../escape.md", "Bad", "th-1", "Thread 1", []byte("nope")); err == nil {
		t.Fatal("expected traversal path error")
	}

	rec1, err := mgr.WriteProjectArtifact("proj-art", "reports/audit.md", "Audit Report", "th-1", "Audit Thread", []byte("# Summary\nAll green\n"))
	if err != nil {
		t.Fatalf("WriteProjectArtifact failed: %v", err)
	}
	if rec1.ProducerThreadID != "th-1" || rec1.ProducerTitle != "Audit Thread" || rec1.Title != "Audit Report" {
		t.Fatalf("unexpected artifact metadata: %+v", rec1)
	}

	rec2, err := mgr.WriteProjectArtifact("proj-art", "data/big.txt", "Large Log", "th-2", "Log Thread", []byte("0123456789abcdef"))
	if err != nil {
		t.Fatalf("WriteProjectArtifact large failed: %v", err)
	}
	if rec2.Size != 16 {
		t.Fatalf("expected size 16, got %d", rec2.Size)
	}

	list, err := mgr.ListProjectArtifacts("proj-art")
	if err != nil {
		t.Fatalf("ListProjectArtifacts failed: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 artifacts, got %d", len(list))
	}

	data, readMeta, truncated, err := mgr.ReadProjectArtifact("proj-art", "data/big.txt", 8)
	if err != nil {
		t.Fatalf("ReadProjectArtifact failed: %v", err)
	}
	if string(data) != "01234567" || !truncated || readMeta.Title != "Large Log" {
		t.Fatalf("unexpected read result: data=%q truncated=%v meta=%+v", string(data), truncated, readMeta)
	}

	if _, err := mgr.AppendProjectMemory("proj-art", "Shared architectural decision", "Coordinator"); err != nil {
		t.Fatalf("AppendProjectMemory failed: %v", err)
	}
	promptSection := mgr.BuildProjectKnowledgePromptSection("proj-art")
	if !strings.Contains(promptSection, "[Project Memory]") || !strings.Contains(promptSection, "[Project Artifacts]") {
		t.Fatalf("expected both sections in prompt, got:\n%s", promptSection)
	}

	if err := mgr.DeleteProjectArtifact("proj-art", "reports/audit.md"); err != nil {
		t.Fatalf("DeleteProjectArtifact failed: %v", err)
	}
	afterDelete, err := mgr.ListProjectArtifacts("proj-art")
	if err != nil {
		t.Fatalf("ListProjectArtifacts after delete failed: %v", err)
	}
	if len(afterDelete) != 1 || afterDelete[0].Path != "data/big.txt" {
		t.Fatalf("expected only data/big.txt after delete, got %+v", afterDelete)
	}
}

func TestBuildProjectKnowledgePromptSectionRetainsNewestTail(t *testing.T) {
	tmp := t.TempDir()
	mgr := NewManager(filepath.Join(tmp, "solir-home"), nil)

	if _, err := mgr.AppendProjectMemory("proj-tail", "OLD_LEGACY_DECISION_001\n"+strings.Repeat("legacy-line\n", 420), "Thread-Old"); err != nil {
		t.Fatalf("AppendProjectMemory old failed: %v", err)
	}
	if _, err := mgr.AppendProjectMemory("proj-tail", "NEW_CRITICAL_DECISION_999", "Thread-New"); err != nil {
		t.Fatalf("AppendProjectMemory new failed: %v", err)
	}

	section := mgr.BuildProjectKnowledgePromptSection("proj-tail")
	if !strings.Contains(section, "NEW_CRITICAL_DECISION_999") {
		t.Fatalf("expected newest decision preserved in bounded prompt, got:\n%s", section)
	}
	if !strings.Contains(section, "older entries omitted") {
		t.Fatalf("expected truncation header in bounded prompt, got:\n%s", section)
	}
	if strings.Contains(section, "OLD_LEGACY_DECISION_001") {
		t.Fatalf("expected oldest entry omitted when exceeding limit, got:\n%s", section)
	}
}

func TestProjectInstructionsFirstWriterAndBound(t *testing.T) {
	mgr := NewManager(t.TempDir(), nil)
	content := "Goal: reduce latency.\n" + strings.Repeat("a", 6000) + "Keep the baseline." + strings.Repeat("b", 6000) + "\nLater: profile first."
	first, err := mgr.WriteProjectMemory("one", content, MissingMemoryRevision)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.WriteProjectMemory("one", "older", MissingMemoryRevision); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("overwriting initial instructions: %v", err)
	}
	got := first.DecisionContext()
	if got != content {
		t.Fatal("standing instructions lost text in the middle")
	}
	stored, err := mgr.ReadProjectMemory("one")
	if err != nil || stored.Content != content {
		t.Fatal("prompt truncation or stale write changed durable memory")
	}
}

func TestMemoryAppendPreservesInstructionsAndSingleNotesHeading(t *testing.T) {
	const marker = "## Project memory <!-- solir:memory:v1 -->"
	const instructions = "Keep the text " + marker + " inline."
	manager := NewManager(t.TempDir(), nil)
	first, err := manager.WriteProjectMemory("scope", instructions, MissingMemoryRevision)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range []string{"first", "second"} {
		if _, err := manager.AppendProjectMemory("scope", entry, "Writer"); err != nil {
			t.Fatal(err)
		}
	}
	snap, err := manager.ReadProjectMemory("scope")
	if err != nil || !strings.HasPrefix(snap.Content, instructions+"\n\n"+marker+"\n\n## [") || strings.Count(snap.Content, "\n"+marker+"\n") != 1 || !strings.Contains(snap.Content, "] Writer\nsecond\n") {
		t.Fatalf("unexpected attributed memory %q %v", snap.Content, err)
	}
	if _, err := manager.WriteProjectMemory("scope", "stale", first.Revision); !errors.Is(err, ErrRevisionConflict) {
		t.Fatal("stale instructions replaced notes")
	}
	empty, err := manager.AppendProjectMemory("other", "fresh", "Writer")
	if err != nil || !strings.HasPrefix(empty.Content, marker+"\n\n## [") || strings.Contains(empty.Content, "second") {
		t.Fatalf("unexpected fresh notes %q %v", empty.Content, err)
	}
}

func TestProjectInstructionBudgetIndependentOfNotes(t *testing.T) {
	mgr := NewManager(t.TempDir(), nil)
	standing := strings.Repeat("é", 16000)
	first, err := mgr.WriteProjectMemory("brief", standing, MissingMemoryRevision)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.WriteProjectMemory("brief", standing+"x", first.Revision); err == nil {
		t.Fatal("oversize instructions accepted")
	}
	next, err := mgr.AppendProjectMemory("brief", strings.Repeat("n", 8000)+"last decision", "Thread")
	if err != nil {
		t.Fatal(err)
	}
	for _, prompt := range []string{next.DecisionContext(), mgr.BuildProjectKnowledgePromptSection("brief")} {
		if !strings.Contains(prompt, standing) || !strings.HasSuffix(prompt, "last decision") || !strings.Contains(prompt, "older entries omitted") {
			t.Fatal("a memory update displaced standing instructions or the latest decision")
		}
	}
}
