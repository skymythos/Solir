package sessionlog

import (
	"path/filepath"
	"testing"
)

func TestSetSessionArchivedAndDelete(t *testing.T) {
	home := t.TempDir()
	store, err := Open(home)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	_, _, err = store.Append(AppendInput{
		SessionID:      "sess-arch-1",
		Title:          "Archive Test",
		CLI:            "codex",
		Type:           "chat.prompt",
		IdempotencyKey: "k-1",
		Payload:        map[string]any{"role": "user", "content": "hi"},
	})
	if err != nil {
		t.Fatalf("Append: %v", err)
	}

	updated, err := store.SetSessionArchived("sess-arch-1", true)
	if err != nil || !updated.Archived {
		t.Fatalf("SetSessionArchived(true) = %+v, err=%v", updated, err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	reopened, err := Open(home)
	if err != nil {
		t.Fatalf("re-Open: %v", err)
	}
	defer func() { _ = reopened.Close() }()
	sums := reopened.ListSummaries()
	if len(sums) != 1 || !sums[0].Archived {
		t.Fatalf("expected persisted archived=true after reopen, got %+v", sums)
	}

	restored, err := reopened.SetSessionArchived("sess-arch-1", false)
	if err != nil || restored.Archived {
		t.Fatalf("SetSessionArchived(false) = %+v, err=%v", restored, err)
	}

	if err := reopened.DeleteSession("sess-arch-1"); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	if len(reopened.ListSummaries()) != 0 {
		t.Fatalf("expected 0 summaries after delete, got %d", len(reopened.ListSummaries()))
	}
	if hits, err := reopened.SearchSessions("Archive Test"); err != nil || len(hits) != 0 {
		t.Fatalf("expected 0 bbolt search hits after delete, got %+v err=%v", hits, err)
	}
	if _, statErr := filepath.Glob(filepath.Join(home, "sessions", "sess-arch-1")); statErr != nil {
		t.Fatalf("unexpected glob error: %v", statErr)
	}
}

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
