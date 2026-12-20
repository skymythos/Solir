package bridgeindex

import (
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestBridgeIndexAllBucketsAndPersistence(t *testing.T) {
	home := t.TempDir()
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }

	s, err := Open(home, WithClock(clock))
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}

	if err := s.PutIMRoute(IMRoute{
		PluginID:  "solir.feishu",
		ChatID:    "oc_chat1",
		ThreadID:  "om_root1",
		SessionID: "sess-1",
		ProjectID: "proj-1",
		OwnerID:   "ou_owner",
	}); err != nil {
		t.Fatalf("PutIMRoute failed: %v", err)
	}
	route, ok, err := s.GetIMRoute("solir.feishu", "oc_chat1", "om_root1")
	if err != nil || !ok || route.SessionID != "sess-1" {
		t.Fatalf("GetIMRoute mismatch: ok=%v err=%v route=%+v", ok, err, route)
	}
	bySess, ok, err := s.GetIMRouteBySession("sess-1")
	if err != nil || !ok || bySess.ChatID != "oc_chat1" || bySess.PluginID != "solir.feishu" {
		t.Fatalf("GetIMRouteBySession mismatch: ok=%v err=%v route=%+v", ok, err, bySess)
	}

	if err := s.PutNotificationOrigin(NotificationOrigin{
		PluginID:  "solir.feishu",
		ChatID:    "oc_chat1",
		MessageID: "om_msg99",
		SessionID: "sess-1",
		PRURL:     "https://github.com/org/repo/pull/42",
		OwnerID:   "ou_owner",
	}); err != nil {
		t.Fatalf("PutNotificationOrigin failed: %v", err)
	}
	origin, ok, err := s.GetNotificationOrigin("solir.feishu", "oc_chat1", "om_msg99")
	if err != nil || !ok || origin.PRURL != "https://github.com/org/repo/pull/42" {
		t.Fatalf("GetNotificationOrigin mismatch: ok=%v err=%v origin=%+v", ok, err, origin)
	}

	if err := s.PutPRSessionRef(PRSessionRef{
		SessionID: "sess-1",
		PRURL:     "https://github.com/org/repo/pull/42",
		Host:      "github.com",
		Owner:     "org",
		Repo:      "repo",
		Number:    42,
		Pinned:    true,
		Mode:      "notify_and_draft",
	}); err != nil {
		t.Fatalf("PutPRSessionRef failed: %v", err)
	}
	refs, err := s.ListPRSessionRefs("sess-1")
	if err != nil || len(refs) != 1 || refs[0].Number != 42 {
		t.Fatalf("ListPRSessionRefs mismatch: err=%v refs=%+v", err, refs)
	}
	allRefs, err := s.ListAllPRSessionRefs()
	if err != nil || len(allRefs) != 1 || allRefs[0].PRURL != "https://github.com/org/repo/pull/42" {
		t.Fatalf("ListAllPRSessionRefs mismatch: err=%v allRefs=%+v", err, allRefs)
	}
	byURL, err := s.FindSessionsByPRURL("https://github.com/org/repo/pull/42")
	if err != nil || len(byURL) != 1 || byURL[0].SessionID != "sess-1" {
		t.Fatalf("FindSessionsByPRURL mismatch: err=%v byURL=%+v", err, byURL)
	}

	if err := s.PutGitHubObservation(GitHubObservation{
		Key:        "github.com/org/repo#42",
		Signature:  "sig-v1",
		HeadSHA:    "deadbeef",
		MergeState: "CLEAN",
	}); err != nil {
		t.Fatalf("PutGitHubObservation failed: %v", err)
	}

	if err := s.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	reopened, err := Open(home, WithClock(clock))
	if err != nil {
		t.Fatalf("Reopen failed: %v", err)
	}
	defer func() { _ = reopened.Close() }()

	obs, ok, err := reopened.GetGitHubObservation("github.com/org/repo#42")
	if err != nil || !ok || obs.Signature != "sig-v1" {
		t.Fatalf("reopened GetGitHubObservation mismatch: ok=%v err=%v obs=%+v", ok, err, obs)
	}
	if err := reopened.DeleteIMRoutesBySession("sess-1"); err != nil {
		t.Fatalf("DeleteIMRoutesBySession failed: %v", err)
	}
	_, ok, err = reopened.GetIMRoute("solir.feishu", "oc_chat1", "om_root1")
	if err != nil || ok {
		t.Fatalf("expected route deleted, ok=%v err=%v", ok, err)
	}
	if err := reopened.DeletePRSessionRef("sess-1", "https://github.com/org/repo/pull/42"); err != nil {
		t.Fatalf("DeletePRSessionRef failed: %v", err)
	}
}

func TestBridgeIndexNonceReplayAndDedupeTTL(t *testing.T) {
	home := t.TempDir()
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	s, err := Open(home, WithClock(func() time.Time { return now }))
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer func() { _ = s.Close() }()

	if err := s.PutCardNonce(CardNonce{
		Nonce:           "nonce-1",
		ApprovalID:      "appr-1",
		PluginID:        "solir.feishu",
		SessionID:       "sess-1",
		OwnerID:         "ou_owner",
		RiskTier:        "confirm",
		ExpiresAtUnixMs: now.Add(5 * time.Minute).UnixMilli(),
	}); err != nil {
		t.Fatalf("PutCardNonce failed: %v", err)
	}

	if _, err := s.ConsumeCardNonce("nonce-1", "ou_stranger"); !errors.Is(err, ErrNonceActor) {
		t.Fatalf("expected ErrNonceActor, got %v", err)
	}
	consumed, err := s.ConsumeCardNonce("nonce-1", "ou_owner")
	if err != nil || !consumed.Consumed {
		t.Fatalf("expected successful consume, err=%v consumed=%+v", err, consumed)
	}
	if _, err := s.ConsumeCardNonce("nonce-1", "ou_owner"); !errors.Is(err, ErrNonceConsumed) {
		t.Fatalf("expected ErrNonceConsumed on replay, got %v", err)
	}

	if err := s.PutCardNonce(CardNonce{
		Nonce:           "nonce-expired",
		SessionID:       "sess-1",
		ExpiresAtUnixMs: now.Add(-1 * time.Second).UnixMilli(),
	}); err != nil {
		t.Fatalf("PutCardNonce expired failed: %v", err)
	}
	if _, err := s.ConsumeCardNonce("nonce-expired", ""); !errors.Is(err, ErrNonceExpired) {
		t.Fatalf("expected ErrNonceExpired, got %v", err)
	}

	seen, err := s.MarkInboundSeen("solir.slack", "ev-1")
	if err != nil || seen {
		t.Fatalf("expected first event unseen, seen=%v err=%v", seen, err)
	}
	seen, err = s.MarkInboundSeen("solir.slack", "ev-1")
	if err != nil || !seen {
		t.Fatalf("expected duplicate event seen, seen=%v err=%v", seen, err)
	}

	now = now.Add(11 * time.Minute)
	seen, err = s.MarkInboundSeen("solir.slack", "ev-1")
	if err != nil || seen {
		t.Fatalf("expected expired dedupe entry evicted, seen=%v err=%v", seen, err)
	}

	for i := range 1005 {
		if _, err := s.MarkInboundSeen("solir.slack", fmt.Sprintf("bulk-%d", i)); err != nil {
			t.Fatalf("MarkInboundSeen bulk-%d failed: %v", i, err)
		}
	}
}

func WithClock(clock func() time.Time) Option {
	return func(s *Store) {
		if clock != nil {
			s.now = clock
		}
	}
}
