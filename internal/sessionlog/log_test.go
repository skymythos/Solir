package sessionlog

import (
	"encoding/json"
	"strings"
	"testing"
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
	if _, _, err := st.LoadFast("   "); err == nil {
		t.Fatalf("expected blank sessionId to fail LoadFast at L0")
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
