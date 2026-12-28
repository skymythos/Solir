package sessionlog

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const responseSession = "versions"

func openVersions(t *testing.T, home string) *Store {
	t.Helper()
	store, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	return store
}
func closeVersions(t *testing.T, store *Store) {
	t.Helper()
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
}
func versionTurn(t *testing.T, store *Store, id string, replace *PromptReplacement) EventEnvelope {
	t.Helper()
	start, dup, err := store.Append(AppendInput{SessionID: responseSession, CLI: "codex", Type: "chat.prompt", BlockID: id, BlockKind: BlockText, IdempotencyKey: id, Payload: map[string]string{"content": "question"}, Run: &RunFact{ID: id, Status: "accepted", Receiver: "owner"}, Replace: replace})
	if err != nil || dup {
		t.Fatalf("turn: %v, duplicate %v", err, dup)
	}
	for _, status := range []string{"running", "done"} {
		_, _, err = store.Append(AppendInput{SessionID: responseSession, Type: "run." + status, Run: &RunFact{ID: id, Status: status, Native: &NativeThread{ThreadID: "thread-" + id, TurnID: id, Account: "account", Scope: "scope"}}})
		if err != nil {
			t.Fatal(err)
		}
	}
	return start
}
func responseTarget(store *Store, prompt EventEnvelope, index int) ResponseTarget {
	sum, _ := store.Summary(responseSession)
	return ResponseTarget{SessionID: responseSession, Index: index, Receiver: "owner", Revision: sum.Revision(), BlockID: prompt.BlockID, Seq: prompt.Seq, KeepResponses: true}
}
func regenerateVersion(t *testing.T, store *Store, prompt EventEnvelope, label string) EventEnvelope {
	t.Helper()
	target := responseTarget(store, prompt, 0)
	return versionTurn(t, store, label, &target.PromptReplacement)
}
func selectVersion(t *testing.T, store *Store, prompt EventEnvelope, index int, want string) EventEnvelope {
	t.Helper()
	next, err := store.SelectResponse(t.Context(), responseTarget(store, prompt, index))
	if err != nil || next.BlockID != want || next.ResponseIndex() != index || !next.Restored {
		t.Fatalf("restore %v: %#v, %v", index, next, err)
	}
	if _, ok := store.RecordedEvent(responseSession, prompt.BlockID); ok {
		t.Fatal("receipt from inactive response")
	}
	if _, ok := store.RecordedEvent(responseSession, want); !ok {
		t.Fatal("missing active receipt")
	}
	return next
}
func checkResponseFiles(t *testing.T, s *Store, want int) {
	t.Helper()
	files, err := s.responseInventory(responseSession)
	if err != nil || len(files) != want {
		t.Fatalf("saved variants: %d want %d, %v", len(files), want, err)
	}
	for digest := range files {
		info, err := os.Stat(s.responseFile(responseSession, digest))
		if err != nil || info.Mode().Perm() != 0600 {
			t.Fatal("response storage is not private")
		}
	}
}

func TestResponseTreeRestoresAndPrunesNestedVersions(t *testing.T) {
	home := t.TempDir()
	s := openVersions(t, home)
	prefix := versionTurn(t, s, "prefix", nil)
	a := versionTurn(t, s, "first", nil)
	b := versionTurn(t, s, "follow", nil)
	b2 := regenerateVersion(t, s, b, "follow-2")
	a2 := regenerateVersion(t, s, a, "second")
	a3 := regenerateVersion(t, s, a2, "third")
	checkResponseFiles(t, s, 3)
	orphan := s.responseFile(responseSession, strings.Repeat("a", 64))
	if err := os.WriteFile(orphan, []byte("orphan"), 0600); err != nil {
		t.Fatal(err)
	}
	closeVersions(t, s)
	s = openVersions(t, home)
	defer closeVersions(t, s)
	checkResponseFiles(t, s, 3)
	first := selectVersion(t, s, a3, 0, "first")
	latest := s.History(responseSession).Latest
	if latest.ID != b2.BlockID || !latest.Restored || latest.Native.TurnID != "follow-2" {
		t.Fatalf("wrong restored thread: %#v", latest)
	}
	selectVersion(t, s, b2, 0, "follow")
	second := selectVersion(t, s, first, 1, "second")
	selectVersion(t, s, second, 0, "first")
	if s.History(responseSession).Latest.ID != "follow" {
		t.Fatal("child selection lost")
	}
	checkResponseFiles(t, s, 3)
	if _, err := s.TruncateAfterSeq(responseSession, prefix.Seq+2); err != nil {
		t.Fatal(err)
	}
	checkResponseFiles(t, s, 0)
}
func TestResponseSelectionFailureDoesNotChangeHistory(t *testing.T) {
	s := openVersions(t, t.TempDir())
	defer closeVersions(t, s)
	if _, err := s.archiveResponse(responseSession, nil, 1); !errors.Is(err, ErrHistoryChanged) {
		t.Fatalf("archive empty history: %v", err)
	}
	a := versionTurn(t, s, "first", nil)
	b := regenerateVersion(t, s, a, "next")
	target := responseTarget(s, b, 0)
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.SelectResponse(canceled, target); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	foreign := target
	foreign.Receiver = "other"
	if _, err := s.SelectResponse(t.Context(), foreign); !errors.Is(err, ErrHistoryChanged) {
		t.Fatal(err)
	}
	file := s.responseFile(responseSession, b.Responses[0])
	if err := os.WriteFile(file, []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SelectResponse(t.Context(), target); !errors.Is(err, ErrHistoryChanged) {
		t.Fatal(err)
	}
	if sum, _ := s.Summary(responseSession); sum.Revision() != target.Revision || s.History(responseSession).Latest.ID != b.BlockID {
		t.Fatal("failed selection mutated active thread")
	}
	checkResponseFiles(t, s, 1)
	target.KeepResponses = false
	versionTurn(t, s, "edited", &target.PromptReplacement)
	checkResponseFiles(t, s, 0)
}
func TestResponseStorageRejectsSymlinkDirectory(t *testing.T) {
	home := t.TempDir()
	s := openVersions(t, home)
	defer closeVersions(t, s)
	a := versionTurn(t, s, "first", nil)
	other := t.TempDir()
	if err := os.Symlink(other, filepath.Dir(s.responseFile(responseSession, "x"))); err != nil {
		t.Fatal(err)
	}
	if _, err := s.archiveResponse(responseSession, []EventEnvelope{a}, 1); !errors.Is(err, ErrHistoryChanged) {
		t.Fatal(err)
	}
	if files, err := os.ReadDir(other); err != nil || len(files) != 0 {
		t.Fatal("wrote outside response store")
	}
}
