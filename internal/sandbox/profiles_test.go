package sandbox

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestPolicyStoreProfileCRUDAndDefaultProtection(t *testing.T) {
	solirHome := t.TempDir()
	userHome := t.TempDir()
	store, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}

	snap := store.Snapshot()
	if snap.ActiveProfileID != "default" {
		t.Fatalf("expected active profile default, got %q", snap.ActiveProfileID)
	}
	if len(snap.Profiles) != 1 || snap.Profiles[0].ID != "default" {
		t.Fatalf("expected single default profile on init, got %+v", snap.Profiles)
	}
	if snap.DefaultCooldownSeconds != DefaultProfileCooldownSeconds {
		t.Fatalf("expected default cooldown %d, got %d", DefaultProfileCooldownSeconds, snap.DefaultCooldownSeconds)
	}

	work, err := store.UpsertProfile(ProfileMeta{
		ID:        "work",
		Name:      "Work Account",
		EmailHint: "dev@company.test",
		Priority:  1,
	})
	if err != nil {
		t.Fatalf("UpsertProfile(work): %v", err)
	}
	if work.ID != "work" || work.Name != "Work Account" || work.Priority != 1 {
		t.Fatalf("unexpected upserted profile: %+v", work)
	}

	generated, err := store.UpsertProfile(ProfileMeta{Name: "Personal Backup", Priority: 2})
	if err != nil {
		t.Fatalf("UpsertProfile(generated): %v", err)
	}
	if generated.ID != "personal-backup" {
		t.Fatalf("expected generated slug personal-backup, got %q", generated.ID)
	}

	for _, badID := range []string{"../escape", "a/b", "a\\b", "bad.id", "has space"} {
		if _, err := store.UpsertProfile(ProfileMeta{ID: badID, Name: "Bad"}); err == nil {
			t.Fatalf("expected invalid profile id %q to be rejected", badID)
		}
	}

	if err := store.SetActiveProfile("work"); err != nil {
		t.Fatalf("SetActiveProfile(work): %v", err)
	}
	if err := store.SetActiveProfile("nonexistent"); err == nil {
		t.Fatal("expected SetActiveProfile(nonexistent) to fail")
	}

	if err := store.SetFailoverPolicy("claude", true, []string{"work", generated.ID, "missing"}, 600); err != nil {
		t.Fatalf("SetFailoverPolicy: %v", err)
	}

	if err := store.DeleteProfile("default"); err == nil {
		t.Fatal("expected DeleteProfile(default) to fail")
	}
	if err := store.DeleteProfile("work"); err != nil {
		t.Fatalf("DeleteProfile(work): %v", err)
	}

	afterDelete := store.Snapshot()
	if afterDelete.ActiveProfileID != "default" {
		t.Fatalf("expected ActiveProfileID reset to default after deleting active profile, got %q", afterDelete.ActiveProfileID)
	}
	if slices.Contains(afterDelete.FailoverOrderByTool["claude"], "work") {
		t.Fatalf("expected deleted profile scrubbed from failover order, got %v", afterDelete.FailoverOrderByTool["claude"])
	}

	reloaded, err := OpenPolicyStore(solirHome, userHome)
	if err != nil {
		t.Fatalf("reopen PolicyStore: %v", err)
	}
	reloadedSnap := reloaded.Snapshot()
	if reloadedSnap.DefaultCooldownSeconds != 600 || !reloadedSnap.AutoSwitchByTool["claude"] {
		t.Fatalf("expected failover policy to persist across reload, got %+v", reloadedSnap)
	}
	if _, ok := reloaded.ProfileByID(generated.ID); !ok {
		t.Fatalf("expected profile %q to persist across reload", generated.ID)
	}
}

func TestPolicyStoreCooldownAndFailoverSelection(t *testing.T) {
	store, err := OpenPolicyStore(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatalf("OpenPolicyStore: %v", err)
	}

	for _, meta := range []ProfileMeta{
		{ID: "backup-low", Name: "Backup Low", Priority: 2},
		{ID: "backup-high", Name: "Backup High", Priority: 1},
		{ID: "unauth", Name: "Unauth", Priority: 0},
	} {
		if _, err := store.UpsertProfile(meta); err != nil {
			t.Fatalf("UpsertProfile(%s): %v", meta.ID, err)
		}
	}

	isAuth := func(pid string) bool {
		return pid != "unauth"
	}

	now := int64(1700000000)
	chosen, ok := store.SelectNextHealthyProfile("claude", "default", now, isAuth)
	if !ok || chosen.ID != "backup-high" {
		t.Fatalf("expected priority selection backup-high, got ok=%v profile=%+v", ok, chosen)
	}

	if err := store.SetFailoverPolicy("claude", true, []string{"backup-low", "backup-high"}, 300); err != nil {
		t.Fatalf("SetFailoverPolicy: %v", err)
	}
	chosen, ok = store.SelectNextHealthyProfile("claude", "default", now, isAuth)
	if !ok || chosen.ID != "backup-low" {
		t.Fatalf("expected explicit order selection backup-low, got ok=%v profile=%+v", ok, chosen)
	}

	if err := store.MarkProfileCooldown("backup-low", now+120, "429 rate limit"); err != nil {
		t.Fatalf("MarkProfileCooldown: %v", err)
	}
	chosen, ok = store.SelectNextHealthyProfile("claude", "default", now+60, isAuth)
	if !ok || chosen.ID != "backup-high" {
		t.Fatalf("expected backup-low skipped during cooldown, got ok=%v profile=%+v", ok, chosen)
	}

	chosen, ok = store.SelectNextHealthyProfile("claude", "default", now+120, isAuth)
	if !ok || chosen.ID != "backup-low" {
		t.Fatalf("expected backup-low eligible after cooldown expiry, got ok=%v profile=%+v", ok, chosen)
	}

	if _, err := store.UpsertProfile(ProfileMeta{ID: "backup-low", Name: "Backup Low Renamed", Priority: 2}); err != nil {
		t.Fatalf("UpsertProfile rename: %v", err)
	}
	meta, found := store.ProfileByID("backup-low")
	if !found || meta.CooldownUntilUnix != now+120 || meta.CooldownReason != "429 rate limit" {
		t.Fatalf("expected rename upsert to preserve active cooldown, got %+v", meta)
	}

	if err := store.MarkProfileCooldown("backup-high", now+500, "quota exceeded"); err != nil {
		t.Fatalf("MarkProfileCooldown(backup-high): %v", err)
	}
	if _, ok = store.SelectNextHealthyProfile("claude", "default", now+10, isAuth); ok {
		t.Fatal("expected no healthy candidate when all authenticated backups are in cooldown")
	}
}

func TestLayoutProfileAuthIsolationAndRemoval(t *testing.T) {
	userHome := t.TempDir()
	hostCodexDir := filepath.Join(userHome, ".codex")
	if err := os.MkdirAll(hostCodexDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(hostCodexDir, "auth.json"), []byte(`{"token":"host"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	layout, err := NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if layout.HasProfileAuth("work", "codex") {
		t.Fatal("expected isolated profile auth check to ignore host home credentials")
	}

	workCodex := filepath.Join(layout.ProfileHome("work"), ".codex")
	if err := os.MkdirAll(workCodex, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workCodex, "auth.json"), []byte(`{"token":"work"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if !layout.HasProfileAuth("work", "codex") {
		t.Fatal("expected HasProfileAuth(work, codex) to return true")
	}
	if layout.HasProfileAuth("default", "codex") {
		t.Fatal("expected default profile to remain unauthenticated")
	}

	if err := layout.RemoveProfile("default"); err == nil {
		t.Fatal("expected RemoveProfile(default) to be refused")
	}
	if err := layout.RemoveProfile("../outside"); err == nil {
		t.Fatal("expected RemoveProfile traversal to be refused")
	}
	if err := layout.RemoveProfile("work"); err != nil {
		t.Fatalf("RemoveProfile(work): %v", err)
	}
	if _, err := os.Stat(filepath.Join(layout.Root, "profiles", "work")); !os.IsNotExist(err) {
		t.Fatalf("expected work profile dir removed, stat err=%v", err)
	}
}
