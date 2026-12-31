package sessionlog

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAppendReplayIdempotencyAndZeroSQLiteRebuild(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	ev1, dup, err := st.Append(AppendInput{
		SessionID:      "sess-alpha",
		Title:          "Refactor Auth",
		CLI:            "claude",
		Type:           "block.delta",
		BlockID:        "blk-1",
		BlockKind:      BlockText,
		IdempotencyKey: "idem-001",
		Payload:        map[string]string{"delta": "Hello Stave"},
	})
	if err != nil || dup || ev1.Seq != 1 {
		t.Fatalf("unexpected first append: ev=%+v dup=%v err=%v", ev1, dup, err)
	}

	// Duplicate idempotencyKey must return original seq without creating seq 2 (INV-05).
	evDup, dup2, err := st.Append(AppendInput{
		SessionID:      "sess-alpha",
		Type:           "block.delta",
		BlockID:        "blk-1",
		BlockKind:      BlockText,
		IdempotencyKey: "idem-001",
		Payload:        map[string]string{"delta": "Duplicate"},
	})
	if err != nil || !dup2 || evDup.Seq != 1 {
		t.Fatalf("expected deduplicated seq=1, got ev=%+v dup=%v err=%v", evDup, dup2, err)
	}

	// Large payload (>64KB) must be offloaded to solir:// attachment (INV-08).
	huge := strings.Repeat("A", MaxInlinePayloadBytes+1024)
	evLarge, dup3, err := st.Append(AppendInput{
		SessionID: "sess-alpha",
		Type:      "block.diff",
		BlockID:   "blk-diff-1",
		BlockKind: BlockDiff,
		Payload:   map[string]string{"patch": huge},
	})
	if err != nil || dup3 || evLarge.Seq != 2 {
		t.Fatalf("unexpected large append: ev=%+v dup=%v err=%v", evLarge, dup3, err)
	}
	if !strings.HasPrefix(evLarge.AttachmentURI, "solir://attachments/sess-alpha/") {
		t.Fatalf("expected solir:// attachment URI, got %q", evLarge.AttachmentURI)
	}
	if len(evLarge.Payload) > MaxInlinePayloadBytes {
		t.Fatalf("inline payload exceeded 64KB invariant: %d", len(evLarge.Payload))
	}

	digest := strings.TrimPrefix(evLarge.AttachmentURI, "solir://attachments/sess-alpha/")
	raw, err := st.ReadAttachment("sess-alpha", digest)
	if err != nil {
		t.Fatalf("read attachment: %v", err)
	}
	var decoded map[string]string
	if err := json.Unmarshal(raw, &decoded); err != nil || len(decoded["patch"]) != len(huge) {
		t.Fatalf("attachment content mismatch")
	}

	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	st2, err := Open(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer func() { _ = st2.Close() }()
	sums := st2.ListSummaries()
	if len(sums) != 1 || sums[0].LastSeq != 2 || sums[0].Title != "Refactor Auth" {
		t.Fatalf("unexpected rebuilt summaries: %+v", sums)
	}
	replayed, err := st2.Replay("sess-alpha", 1)
	if err != nil || len(replayed) != 1 || replayed[0].Seq != 2 {
		t.Fatalf("unexpected replay after seq=1: %+v err=%v", replayed, err)
	}
}

func TestSessionLogL0BoundaryParsing(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer func() { _ = st.Close() }()
	if _, _, err := st.Append(AppendInput{SessionID: "../escape", Type: "ev"}); err == nil {
		t.Fatalf("expected traversal sessionId to fail at L0")
	}
	if _, _, err := st.Append(AppendInput{SessionID: "sess-1", Type: "   "}); err == nil {
		t.Fatalf("expected blank event type to fail at L0")
	}
	if _, err := st.Replay("   ", 0); err == nil {
		t.Fatalf("expected blank sessionId to fail Replay at L0")
	}
	ev, _, err := st.Append(AppendInput{
		SessionID: " sess-trim ",
		Title:     "  Trimmed Title  ",
		CLI:       "  claude  ",
		Type:      "  block.delta  ",
	})
	if err != nil {
		t.Fatalf("Append failed: %v", err)
	}
	if ev.SessionID != "sess-trim" || ev.Type != "block.delta" {
		t.Fatalf("expected L0 normalized envelope, got %+v", ev)
	}
	sums := st.ListSummaries()
	if len(sums) != 1 || sums[0].Title != "Trimmed Title" || sums[0].CLI != "claude" {
		t.Fatalf("expected L0 normalized summary, got %+v", sums)
	}
}

func TestColdHistorySurvivesTwoCompressionsAndRetryAfterRestart(t *testing.T) {
	home := t.TempDir()
	st, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	input := AppendInput{SessionID: "continued", Type: "chat.prompt", IdempotencyKey: "first"}
	for _, key := range []string{"first", "next"} {
		input.IdempotencyKey = key
		if _, _, err := st.Append(input); err != nil {
			t.Fatal(err)
		}
		sum := st.summaries[input.SessionID]
		if sum == nil {
			t.Fatal("missing session summary")
		}
		sum.UpdatedAt = time.Time{}
		if ids, err := st.ArchiveColdSessions(time.Hour); err != nil || len(ids) != 1 {
			t.Fatalf("compress: %v %v", ids, err)
		}
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := reopened.Close(); err != nil {
			t.Error(err)
		}
	}()
	events, err := reopened.Replay(input.SessionID, 0)
	if err != nil || len(events) != 2 || events[0].Seq != 1 || events[1].Seq != 2 {
		t.Errorf("lost history: %v %v", events, err)
	}
	input.IdempotencyKey = "first"
	ev, dup, err := reopened.Append(input)
	if err != nil || !dup || ev.Seq != 1 {
		t.Fatalf("retry created another event: %v %v %v", ev, dup, err)
	}
}

func TestFailedAppendDoesNotPublishOrAdvanceSequence(t *testing.T) {
	home := t.TempDir()
	st, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := st.Close(); err != nil {
			t.Error(err)
		}
	}()
	path := filepath.Join(home, "sessions", "sid", "events.0001.jsonl")
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	input := AppendInput{SessionID: "sid", Type: "chat.prompt", IdempotencyKey: "once"}
	if _, _, err := st.Append(input); err == nil {
		t.Fatal("accepted unwritable shard")
	}
	if len(st.ListSummaries()) != 0 {
		t.Error("published a phantom session")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	ev, dup, err := st.Append(input)
	if err != nil || dup || ev.Seq != 1 {
		t.Fatalf("retry skipped an event: %v %v %v", ev, dup, err)
	}
}

func TestCommittedEventSurvivesSummaryFailure(t *testing.T) {
	home := t.TempDir()
	st, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "sessions", "sid", "summary.json")
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	input := AppendInput{SessionID: "sid", Type: "approval.requested", IdempotencyKey: "once"}
	if _, _, err := st.Append(input); err != nil {
		t.Errorf("committed event reported as failed: %v", err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, dup, err := st.Append(input); err != nil || !dup {
		t.Errorf("committed event was repeated: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := reopened.Close(); err != nil {
			t.Error(err)
		}
	}()
	sums := reopened.ListSummaries()
	if len(sums) != 1 || sums[0].LastSeq != 1 || sums[0].EventCount != 1 || !sums[0].PendingApproval {
		t.Fatalf("inconsistent recovered summary: %v", sums)
	}
}

func TestNoticeReceiptBindsContentAndKind(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	for _, text := range []string{"result", strings.Repeat("x", MaxInlinePayloadBytes)} {
		input := AppendInput{SessionID: "session", Type: "thread.notice", BlockID: "block", BlockKind: BlockNotice, IdempotencyKey: digestOf([]byte(text)), Payload: map[string]string{"content": text, "threadId": "one", "role": "system"}}
		first, duplicate, err := s.Append(input)
		if err != nil || duplicate {
			t.Fatal(err)
		}
		next, duplicate, err := s.Append(input)
		if err != nil || !duplicate || first.Seq != next.Seq {
			t.Fatal("retry did not match", err)
		}
		for _, payload := range []map[string]string{{"role": "system", "threadId": "two", "content": text}, {"role": "system", "threadId": "one", "content": text, "isError": "true"}, {"role": "system", "threadId": "one", "content": text + "!"}} {
			changed := input
			changed.Payload = payload
			if _, _, err = s.Append(changed); err == nil {
				t.Fatal("notice key acknowledged a different payload")
			}
		}
		input.BlockKind = BlockText
		if _, _, err = s.Append(input); err == nil {
			t.Fatal("a text block reused a notice key")
		}
	}
}
