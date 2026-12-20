package sessionlog

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDeleteSessionsBatch(t *testing.T) {
	home := t.TempDir()
	store, err := Open(home)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	for _, item := range []struct {
		id    string
		title string
	}{
		{id: "sess-keep", title: "Keep Session"},
		{id: "sess-del-1", title: "Purge Alpha"},
		{id: "sess-del-2", title: "Purge Beta"},
	} {
		_, _, err = store.Append(AppendInput{
			SessionID:      item.id,
			Title:          item.title,
			CLI:            "codex",
			Type:           "chat.prompt",
			IdempotencyKey: "k-" + item.id,
			Payload:        map[string]any{"role": "user", "content": "hi"},
		})
		if err != nil {
			t.Fatalf("Append(%s): %v", item.id, err)
		}
	}

	if err := store.DeleteSessions([]string{"  ", "sess-del-1", "sess-del-1", "sess-del-2"}); err != nil {
		t.Fatalf("DeleteSessions: %v", err)
	}

	sums := store.ListSummaries()
	if len(sums) != 1 || sums[0].ID != "sess-keep" {
		t.Fatalf("expected only sess-keep remaining, got %+v", sums)
	}
	if hits, err := store.SearchSessions("Purge"); err != nil || len(hits) != 0 {
		t.Fatalf("expected 0 bbolt hits for deleted sessions, got %+v err=%v", hits, err)
	}
	if hits, err := store.SearchSessions("Keep"); err != nil || len(hits) != 1 || hits[0].ID != "sess-keep" {
		t.Fatalf("expected sess-keep in bbolt search, got %+v err=%v", hits, err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	reopened, err := Open(home)
	if err != nil {
		t.Fatalf("re-Open: %v", err)
	}
	defer func() { _ = reopened.Close() }()
	reopenedSums := reopened.ListSummaries()
	if len(reopenedSums) != 1 || reopenedSums[0].ID != "sess-keep" {
		t.Fatalf("expected only sess-keep after reopen, got %+v", reopenedSums)
	}
}

func TestInvalidSessionIDsNeverTargetStorageRoots(t *testing.T) {
	store, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = store.Close() }()
	for _, root := range []string{store.rootDir, store.archiveDir} {
		if err := os.MkdirAll(root, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, "keep"), []byte("ok"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	invalid := []string{" . ", "..", "nested/session", "a\\b", "bad\x00id"}
	if err := store.DeleteSessions(invalid); err != nil {
		t.Fatal(err)
	}
	for _, root := range []string{store.rootDir, store.archiveDir} {
		body, err := os.ReadFile(filepath.Join(root, "keep"))
		if err != nil || string(body) != "ok" {
			t.Fatalf("storage root affected: %s %v", root, err)
		}
	}
}
