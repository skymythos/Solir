package sessionlog

import (
	"path/filepath"
	"testing"
)

func TestTruncateAfterSeqRewritesShardsRebuildsIdemAndCleansBboltIndex(t *testing.T) {
	home := t.TempDir()
	st, err := Open(home)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	st.shardMaxEvents = 2

	inputs := []AppendInput{
		{
			SessionID:      "sess-trunc",
			Title:          "Alpha Session",
			CLI:            "claude",
			Type:           "chat.prompt",
			BlockID:        "blk-u-1",
			BlockKind:      BlockText,
			IdempotencyKey: "k-1",
			Payload:        map[string]string{"role": "user", "content": "keepword-one alpha"},
		},
		{
			SessionID: "sess-trunc",
			Type:      "item.completed",
			BlockID:   "blk-a-1",
			BlockKind: BlockText,
			Payload:   map[string]string{"role": "assistant", "content": "keepword-two reply"},
		},
		{
			SessionID:      "sess-trunc",
			Type:           "chat.prompt",
			BlockID:        "blk-u-2",
			BlockKind:      BlockText,
			IdempotencyKey: "k-2",
			Payload:        map[string]string{"role": "user", "content": "dropword-three obsolete"},
		},
		{
			SessionID: "sess-trunc",
			Type:      "approval.requested",
			BlockID:   "blk-ap-2",
			BlockKind: BlockApproval,
			Payload:   map[string]string{"content": "dropword-four approval"},
		},
	}
	for i, in := range inputs {
		if _, _, appendErr := st.Append(in); appendErr != nil {
			t.Fatalf("Append %d: %v", i, appendErr)
		}
	}

	shardsBefore, err := listShardFiles(filepath.Join(st.rootDir, "sess-trunc"))
	if err != nil || len(shardsBefore) != 2 {
		t.Fatalf("expected 2 shards before truncate, got %v err=%v", shardsBefore, err)
	}

	sum, err := st.TruncateAfterSeq("sess-trunc", 2)
	if err != nil {
		t.Fatalf("TruncateAfterSeq: %v", err)
	}
	if sum.LastSeq != 2 || sum.EventCount != 2 || sum.PendingApproval {
		t.Fatalf("unexpected truncated summary: %+v", sum)
	}

	shardsAfter, err := listShardFiles(filepath.Join(st.rootDir, "sess-trunc"))
	if err != nil || len(shardsAfter) != 1 || filepath.Base(shardsAfter[0]) != "events.0001.jsonl" {
		t.Fatalf("expected only events.0001.jsonl after truncate, got %v err=%v", shardsAfter, err)
	}
	replayed, err := st.Replay("sess-trunc", 0)
	if err != nil || len(replayed) != 2 || replayed[0].Seq != 1 || replayed[1].Seq != 2 {
		t.Fatalf("unexpected replayed events: %+v err=%v", replayed, err)
	}

	keptHits, err := st.SearchSessions("keepword")
	if err != nil || len(keptHits) != 1 || keptHits[0].ID != "sess-trunc" {
		t.Fatalf("expected retained term searchable, got %+v err=%v", keptHits, err)
	}
	droppedHits, err := st.SearchSessions("dropword")
	if err != nil || len(droppedHits) != 0 {
		t.Fatalf("expected truncated term removed from bbolt index, got %+v err=%v", droppedHits, err)
	}

	evDup, dup1, err := st.Append(AppendInput{
		SessionID:      "sess-trunc",
		Type:           "chat.prompt",
		IdempotencyKey: "k-1",
		Payload:        map[string]string{"content": "duplicate k-1"},
	})
	if err != nil || !dup1 || evDup.Seq != 1 {
		t.Fatalf("expected retained idempotency key k-1 preserved, got ev=%+v dup=%v err=%v", evDup, dup1, err)
	}

	evReused, dup2, err := st.Append(AppendInput{
		SessionID:      "sess-trunc",
		Type:           "chat.prompt",
		IdempotencyKey: "k-2",
		Payload:        map[string]string{"content": "resent-after-revert"},
	})
	if err != nil || dup2 || evReused.Seq != 3 {
		t.Fatalf("expected truncated idempotency key k-2 reusable at seq 3, got ev=%+v dup=%v err=%v", evReused, dup2, err)
	}

	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	reopened, err := Open(home)
	if err != nil {
		t.Fatalf("Reopen: %v", err)
	}
	defer func() { _ = reopened.Close() }()

	replayed2, err := reopened.Replay("sess-trunc", 0)
	if err != nil || len(replayed2) != 3 || replayed2[2].Seq != 3 {
		t.Fatalf("unexpected replayed events after reopen: %+v err=%v", replayed2, err)
	}
	droppedAfterReopen, err := reopened.SearchSessions("dropword")
	if err != nil || len(droppedAfterReopen) != 0 {
		t.Fatalf("expected truncated terms absent after reopen, got %+v err=%v", droppedAfterReopen, err)
	}
}

func TestTruncateAfterSeqToZeroAndErrors(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = st.Close() }()

	if _, err := st.TruncateAfterSeq("../bad", 0); err == nil {
		t.Fatal("expected error for invalid sessionId")
	}
	if _, err := st.TruncateAfterSeq("missing-sess", 0); err == nil {
		t.Fatal("expected error for unknown session")
	}

	if _, _, err := st.Append(AppendInput{
		SessionID: "sess-zero",
		Title:     "Zero Reset",
		Type:      "chat.prompt",
		Payload:   map[string]string{"content": "ephemeral-token-xyz"},
	}); err != nil {
		t.Fatalf("Append: %v", err)
	}

	sum, err := st.TruncateAfterSeq("sess-zero", 0)
	if err != nil {
		t.Fatalf("TruncateAfterSeq(0): %v", err)
	}
	if sum.LastSeq != 0 || sum.EventCount != 0 {
		t.Fatalf("expected zeroed summary, got %+v", sum)
	}
	replayed, err := st.Replay("sess-zero", 0)
	if err != nil || len(replayed) != 0 {
		t.Fatalf("expected 0 events after truncate to 0, got %+v err=%v", replayed, err)
	}
	hits, err := st.SearchSessions("ephemeral")
	if err != nil || len(hits) != 0 {
		t.Fatalf("expected body token cleared after truncate to 0, got %+v err=%v", hits, err)
	}
	titleHits, err := st.SearchSessions("zero reset")
	if err != nil || len(titleHits) != 1 {
		t.Fatalf("expected title search preserved after truncate to 0, got %+v err=%v", titleHits, err)
	}
}

func TestRewindKeepsOnlyCompleteRunOutcomes(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const sid = "sess-rewind"
	appendPhase := func(id, status string) error {
		t.Helper()
		kind := "run." + status
		if status == "accepted" {
			kind = "chat.prompt"
		}
		_, _, err := st.Append(AppendInput{SessionID: sid, Type: kind, Run: &RunFact{ID: id, Status: status}})
		return err
	}
	if err := appendPhase("one", "accepted"); err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"done", "typo"} {
		if appendPhase("one", status) == nil {
			t.Fatalf("accepted invalid transition to %s", status)
		}
	}
	if err := appendPhase("one", "running"); err != nil {
		t.Fatal(err)
	}
	out, _, err := st.Append(AppendInput{SessionID: sid, Type: "chat.response"})
	if err != nil {
		t.Fatal(err)
	}
	if err := appendPhase("one", "done"); err != nil {
		t.Fatal(err)
	}
	for _, cut := range []int64{out.Seq, out.Seq - 1} {
		if _, err := st.TruncateAfterSeq(sid, cut); err != nil {
			t.Fatal(err)
		}
		h := st.History(sid)
		if cut == out.Seq && h.Successful.ID != "one" || cut < out.Seq && (h.Successful.ID != "" || h.Latest.Status != "stopped") {
			t.Fatalf("wrong run after rewind to %d: %+v", cut, h)
		}
		if err := appendPhase("two", "accepted"); err != nil {
			t.Fatal(err)
		}
	}
}
