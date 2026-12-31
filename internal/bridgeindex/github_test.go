package bridgeindex

import (
	"testing"
	"time"
)

func TestPRWatchCursorSurvivesReopenAndRejectsStaleAcks(t *testing.T) {
	home := t.TempDir()
	clock := func() time.Time { return time.UnixMilli(7) }
	idx, err := Open(home, WithClock(clock))
	if err != nil {
		t.Fatal(err)
	}
	ref := PRSessionRef{SessionID: "a", PRURL: "https://github.com/a/b/pull/3", Mode: "notify_and_draft"}
	subscribe := func() PRSessionRef {
		t.Helper()
		if err := idx.PutPRSessionRef(ref); err != nil {
			t.Fatal(err)
		}
		refs, err := idx.ListPRSessionRefs(ref.SessionID)
		if err != nil || len(refs) != 1 {
			t.Fatalf("list subscriptions got %+v, %v", refs, err)
		}
		return refs[0]
	}
	active := subscribe()
	notice := PRNotice{Signature: "one", HeadSHA: "head", State: "OPEN"}
	staged, ok, err := idx.StagePRNotice(active, notice)
	if err != nil || !ok || staged.Watch.Pending == nil || staged.Watch.DeliveredSignature != "" {
		t.Fatalf("stage got %+v, %t, %v", staged, ok, err)
	}
	if _, ok, err := idx.StagePRNotice(active, PRNotice{Signature: "two"}); err != nil || ok {
		t.Fatalf("stale stage got %t, %v", ok, err)
	}
	if err := idx.Close(); err != nil {
		t.Fatal(err)
	}
	idx, err = Open(home, WithClock(clock))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = idx.Close() }()
	reopened := subscribe()
	if reopened.Watch.Pending == nil || *reopened.Watch.Pending != notice || reopened.Watch.Revision != staged.Watch.Revision {
		t.Fatalf("pending delivery lost after reopening or duplicate attach, %+v", reopened.Watch)
	}
	ref.Mode = "auto_fix"
	updated := subscribe()
	if updated.Watch.Revision == reopened.Watch.Revision || updated.Watch.PendingRevision != staged.Watch.Revision || updated.Watch.Pending == nil {
		t.Fatalf("mode update lost pending notice %+v", updated.Watch)
	}
	if _, ok, err := idx.ConfirmPRNotice(reopened); err != nil || ok {
		t.Fatalf("late ack accepted across mode update got %t, %v", ok, err)
	}
	confirmed, ok, err := idx.ConfirmPRNotice(updated)
	if err != nil || !ok || confirmed.Watch.Pending != nil || confirmed.Watch.DeliveredSignature != "one" {
		t.Fatalf("confirm got %+v, %t, %v", confirmed, ok, err)
	}
	if _, ok, err := idx.StagePRNotice(confirmed, notice); err != nil || ok {
		t.Fatalf("duplicate stage got %t, %v", ok, err)
	}
	if err := idx.DeletePRSessionRef(ref.SessionID, ref.PRURL); err != nil {
		t.Fatal(err)
	}
	replaced := subscribe()
	if replaced.Watch.Revision == confirmed.Watch.Revision || replaced.Watch.DeliveredSignature != "" {
		t.Fatalf("reattach reused cursor %+v", replaced.Watch)
	}
	if _, ok, err := idx.StagePRNotice(confirmed, PRNotice{Signature: "older"}); err != nil || ok {
		t.Fatalf("late read after reattach got %t, %v", ok, err)
	}
	if _, ok, err := idx.ConfirmPRNotice(staged); err != nil || ok {
		t.Fatalf("late ack after reattach got %t, %v", ok, err)
	}
}
