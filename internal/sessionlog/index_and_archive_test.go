package sessionlog

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestBboltDerivedIndexSnapshotAndZstdColdArchive(t *testing.T) {
	home := t.TempDir()
	st, err := Open(home)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	_, _, err = st.Append(AppendInput{
		SessionID: "sess-quantum",
		Title:     "PQC Hybrid Handshake Review",
		CLI:       "claude",
		Type:      "chat.prompt",
		Payload:   map[string]string{"text": "verify ml-kem-1024"},
	})
	if err != nil {
		t.Fatalf("Append 1: %v", err)
	}

	// 1. Snapshot checkpoint + tail delta fast hydration
	snap, err := st.WriteSnapshot("sess-quantum", json.RawMessage(`{"summary":"checkpoint-at-1"}`))
	if err != nil {
		t.Fatalf("WriteSnapshot: %v", err)
	}
	if snap.LastSeq != 1 {
		t.Fatalf("expected snapshot seq=1, got %d", snap.LastSeq)
	}
	_, _, err = st.Append(AppendInput{
		SessionID: "sess-quantum",
		Type:      "chat.reply",
		Payload:   map[string]string{"text": "tail-delta-after-checkpoint"},
	})
	if err != nil {
		t.Fatalf("Append 2: %v", err)
	}

	loadedSnap, delta, err := st.LoadFast("sess-quantum")
	if err != nil || loadedSnap == nil || len(delta) != 1 || delta[0].Seq != 2 {
		t.Fatalf("LoadFast mismatch: err=%v snap=%+v delta=%+v", err, loadedSnap, delta)
	}

	// 2. Search via pure-Go bbolt derived index & rebuild after deleting sessions.bbolt
	hits, err := st.SearchSessions("quantum handshake")
	if err != nil || len(hits) != 1 || hits[0].ID != "sess-quantum" {
		t.Fatalf("SearchSessions failed: err=%v hits=%+v", err, hits)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := os.Remove(st.DerivedIndexPath()); err != nil {
		t.Fatalf("delete derived bbolt index: %v", err)
	}
	reopened, err := Open(home)
	if err != nil {
		t.Fatalf("reopen after index deletion: %v", err)
	}
	defer func() { _ = reopened.Close() }()
	hits2, err := reopened.SearchSessions("quantum")
	if err != nil || len(hits2) != 1 {
		t.Fatalf("rebuilt index search failed: err=%v hits=%+v", err, hits2)
	}
	bodyHits, err := reopened.SearchSessions("ml kem 1024")
	if err != nil || len(bodyHits) != 1 || bodyHits[0].ID != "sess-quantum" {
		t.Fatalf("rebuilt full-text body search failed: err=%v hits=%+v", err, bodyHits)
	}

	// 3. Cold session Zstd archival & transparent replay from .jsonl.zst
	reopened.mu.Lock()
	reopened.summaries["sess-quantum"].UpdatedAt = time.Now().UTC().Add(-10 * 24 * time.Hour)
	reopened.mu.Unlock()

	archived, err := reopened.ArchiveColdSessions(7 * 24 * time.Hour)
	if err != nil || len(archived) != 1 || archived[0] != "sess-quantum" {
		t.Fatalf("ArchiveColdSessions failed: err=%v archived=%+v", err, archived)
	}
	replayed, err := reopened.Replay("sess-quantum", 0)
	if err != nil || len(replayed) != 2 {
		t.Fatalf("transparent Zstd replay failed: err=%v len=%d", err, len(replayed))
	}
}

func TestPersistentBboltHandleFullTextSearchAndTitleUpdate(t *testing.T) {
	home := t.TempDir()
	st, err := Open(home)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = st.Close() }()

	if _, _, err := st.Append(AppendInput{
		SessionID: "sess-vault-1",
		Title:     "Legacy Phoenix Plan",
		CLI:       "claude",
		Type:      "chat.prompt",
		BlockID:   "blk-1",
		BlockKind: BlockText,
		Payload:   map[string]string{"role": "user", "content": "Investigate zero-copy bbolt compaction and zstd vault indexing"},
	}); err != nil {
		t.Fatalf("Append 1: %v", err)
	}

	st.indexMu.Lock()
	firstHandle := st.indexDB
	st.indexMu.Unlock()
	if firstHandle == nil {
		t.Fatalf("expected persistent bbolt index handle to stay open")
	}

	if _, _, err := st.Append(AppendInput{
		SessionID: "sess-vault-1",
		Title:     "Renamed Orion Plan",
		CLI:       "claude",
		Type:      "item.completed",
		BlockID:   "blk-2",
		BlockKind: BlockText,
		Payload:   map[string]string{"role": "assistant", "content": "Verified inverted posting table with bounded tokens"},
	}); err != nil {
		t.Fatalf("Append 2: %v", err)
	}

	st.indexMu.Lock()
	secondHandle := st.indexDB
	st.indexMu.Unlock()
	if secondHandle != firstHandle {
		t.Fatalf("expected Append to reuse persistent bbolt handle without reopen")
	}

	staleHits, err := st.SearchSessions("phoenix")
	if err != nil || len(staleHits) != 0 {
		t.Fatalf("expected stale title term removed after title update, got hits=%+v err=%v", staleHits, err)
	}
	newTitleHits, err := st.SearchSessions("orion")
	if err != nil || len(newTitleHits) != 1 || newTitleHits[0].ID != "sess-vault-1" {
		t.Fatalf("expected updated title match, got hits=%+v err=%v", newTitleHits, err)
	}

	fullTextHits, err := st.SearchSessionsWithSnippets("compaction zstd", 10)
	if err != nil || len(fullTextHits) != 1 {
		t.Fatalf("expected full-text body search hit, got hits=%+v err=%v", fullTextHits, err)
	}
	if !strings.Contains(strings.ToLower(fullTextHits[0].Snippet), "compaction") {
		t.Fatalf("expected snippet containing matched term, got %q", fullTextHits[0].Snippet)
	}

	info, err := os.Stat(st.rootDir)
	if err != nil {
		t.Fatalf("stat sessions dir: %v", err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("expected 0700 dir perm, got %o", info.Mode().Perm())
	}

	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("second Close should be idempotent: %v", err)
	}
}
