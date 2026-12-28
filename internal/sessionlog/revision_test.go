package sessionlog

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func TestVersionedPageAndPromptReplacement(t *testing.T) {
	home := t.TempDir()
	st, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	st.shardMaxEvents = 2
	const sid = "long"
	for i := 1; i <= 9; i++ {
		key := fmt.Sprint(i)
		_, _, err = st.Append(AppendInput{SessionID: sid, Type: "chat.prompt", BlockID: key, BlockKind: BlockText, IdempotencyKey: key, Payload: map[string]string{"content": "earlier" + key}})
		if err != nil {
			t.Fatal(err)
		}
	}
	summary := st.summaries[sid]
	if summary == nil {
		t.Fatal("missing summary after appending prompts")
	}
	summary.UpdatedAt = time.Unix(1, 0)
	if _, err := st.ArchiveColdSessions(time.Hour); err != nil {
		t.Fatal(err)
	}
	newer, sum, err := st.Page(sid, 0, 0, 4)
	if err != nil || len(newer) != 4 || newer[0].Seq != 6 {
		t.Fatalf("head: %+v %v", newer, err)
	}
	older, _, err := st.Page(sid, 6, sum.Epoch, 4)
	if err != nil || len(older) != 4 || older[0].Seq != 2 || older[3].Seq != 5 {
		t.Fatalf("older: %+v %v", older, err)
	}
	in := AppendInput{SessionID: sid, Type: "chat.prompt", BlockID: "edited", BlockKind: BlockText, IdempotencyKey: "edit", Run: &RunFact{ID: "run", Status: "accepted"}, Payload: map[string]string{"content": "corrected"}, Replace: &PromptReplacement{Seq: 4, BlockID: "wrong", Revision: sum.Revision()}}
	if _, _, err := st.Append(in); !errors.Is(err, ErrHistoryChanged) {
		t.Fatalf("stale: %v", err)
	}
	in.Replace.BlockID = "4"
	ev, dup, err := st.Append(in)
	if err != nil || dup || ev.Seq != 4 || ev.Epoch != sum.Epoch+1 {
		t.Fatalf("edit: %+v %v", ev, err)
	}
	if _, _, err := st.Page(sid, 6, sum.Epoch, 4); !errors.Is(err, ErrHistoryChanged) {
		t.Fatalf("old cursor: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reopened.Close(); err != nil {
			t.Error(err)
		}
	})
	after, meta, err := reopened.Page(sid, 0, 0, 10)
	if err != nil || meta.Epoch != ev.Epoch || len(after) != 4 || after[3].BlockID != "edited" {
		t.Fatalf("reopen: %+v %v", after, err)
	}
	if _, found := reopened.RecordedEvent(sid, "7"); found {
		t.Fatal("stale receipt")
	}
	if _, dup, err := reopened.Append(in); err != nil || !dup {
		t.Fatalf("repeat: %v", err)
	}
	in.IdempotencyKey = "concurrent"
	if _, _, err := reopened.Append(in); !errors.Is(err, ErrHistoryChanged) {
		t.Fatalf("competing commit: %v", err)
	}
}

func TestHistoryRewriteRecoversBeforeReplay(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	st.shardMaxEvents = 1
	for _, title := range []string{"a", "b", "c"} {
		if _, _, err := st.Append(AppendInput{SessionID: "a", Type: "chat.prompt", BlockID: title}); err != nil {
			t.Fatal(err)
		}
	}
	sum, _ := st.Summary("a")
	target := filepath.Join(st.rootDir, "a", "rewrite.pending")
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	revised := EventEnvelope{SessionID: "a", BlockID: "replacement", Type: "chat.prompt", Epoch: sum.Epoch + 1, Seq: 1, CreatedAt: time.Now()}
	if err := writeEnvelopesJSONL(target, []EventEnvelope{revised}); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reopened.Close(); err != nil {
			t.Error(err)
		}
	})
	events, meta, err := reopened.Page("a", 0, revised.Epoch, 8)
	if err != nil || len(events) != 1 || meta.LastSeq != 1 || events[0].BlockID != revised.BlockID {
		t.Fatalf("recovered %+v %v", events, err)
	}
}

func TestBranchCommitBoundToParentVersion(t *testing.T) {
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
	for _, key := range []string{"intro", "query", "answer", "later"} {
		_, _, err = st.Append(AppendInput{SessionID: "parent", Type: "chat.prompt", BlockID: key, BlockKind: BlockText, IdempotencyKey: key, Payload: map[string]string{"content": key}})
		if err != nil {
			t.Fatal(err)
		}
	}
	point, err := st.Branch(BranchRequest{SessionID: "parent", Seq: 3, Anchor: "answer"})
	if err != nil {
		t.Fatal(err)
	}
	target := SessionSummary{ID: "child", Title: "Review copy", ProjectID: "one", CLI: "codex"}
	origin := Origin{Receiver: "intended", Tool: "codex"}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := st.CreateBranch(ctx, target, point, origin); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	if _, exists := st.Summary("child"); exists {
		t.Fatal("partial child after cancel")
	}
	sum, err := st.CreateBranch(t.Context(), target, point, origin)
	if err != nil || sum.LastSeq != 4 || sum.EventCount != 3 {
		t.Fatalf("create: %+v %v", sum, err)
	}
	if _, err := st.CreateBranch(t.Context(), target, point, origin); !errors.Is(err, ErrHistoryChanged) {
		t.Fatalf("branch overwritten: %v", err)
	}
	if _, err := st.TruncateAfterSeq("parent", 1); err != nil {
		t.Fatal(err)
	}
	target.ID = "race"
	if _, err := st.CreateBranch(t.Context(), target, point, origin); !errors.Is(err, ErrHistoryChanged) {
		t.Fatalf("obsolete parent: %v", err)
	}
	if _, exists := st.Summary("race"); exists {
		t.Fatal("obsolete child registered")
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	next, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	st = next
	events, _, err := st.Page("child", 0, sum.Epoch, 8)
	if err != nil || len(events) != 3 || events[2].BlockID == "answer" || events[0].IdempotencyKey != "" {
		t.Fatalf("reopen: %+v %v", events, err)
	}
	if h := st.History("child"); h.Origin == nil || *h.Origin != origin || h.Latest.ID != "" {
		t.Fatalf("incorrect private state %+v", h)
	}
	hits, err := st.SearchSessions("query")
	if err != nil || len(hits) != 1 || hits[0].ID != "child" {
		t.Fatalf("wrong index: %+v %v", hits, err)
	}
}

func TestSideContextOnlyReadsRecentParentTurns(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := st.Close(); err != nil {
			t.Error(err)
		}
	}()
	st.shardMaxEvents = 10
	for i := 1; i <= 65; i++ {
		_, _, err := st.Append(AppendInput{SessionID: "source", BlockID: fmt.Sprint(i), Type: "chat.prompt", BlockKind: BlockText})
		if err != nil {
			t.Fatal(err)
		}
	}
	req := BranchRequest{SessionID: "source", Seq: 62, Anchor: "62", SideChat: true}
	point, err := st.Branch(req)
	if err != nil || len(point.Events) != 50 || point.Events[0].BlockID != "13" || point.Events[49].BlockID != "62" {
		t.Fatalf("unexpected side conversation at the chosen message: %v %v", point, err)
	}
	req.SideChat = false
	point, err = st.Branch(req)
	if err != nil || len(point.Events) != 62 || point.Events[0].Seq != 1 {
		t.Fatalf("branch lost visible history %v %v", point, err)
	}
}
