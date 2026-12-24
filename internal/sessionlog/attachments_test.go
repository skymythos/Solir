package sessionlog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAttachmentIntegrity(t *testing.T) {
	s := openVersions(t, t.TempDir())
	defer closeVersions(t, s)
	const owner = "sess-media"
	data := []byte("original")
	digest, uri, err := s.StoreAttachment(owner, data)
	if err != nil {
		t.Fatal(err)
	}
	second, _, err := s.StoreAttachment(owner, data)
	if err != nil || second != digest {
		t.Fatalf("reuse: %q %v", second, err)
	}
	original, path, err := s.ResolveAttachmentURI(owner, uri)
	if err != nil || original != digest {
		t.Fatalf("resolve: %q %v", original, err)
	}
	if _, err = s.ReadAttachmentURI("other", uri); err == nil {
		t.Fatal("accepted another session")
	}
	if _, err = s.ReadAttachment(owner, digest+" "); err == nil {
		t.Fatal("accepted noncanonical digest")
	}
	if err = os.WriteFile(path, []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	reject := func() {
		t.Helper()
		if _, err := s.ReadAttachmentURI(owner, uri); err == nil {
			t.Fatal("read invalid attachment")
		}
		if _, _, err := s.ResolveAttachmentURI(owner, uri); err == nil {
			t.Fatal("resolved invalid attachment")
		}
		if _, _, err := s.StoreAttachment(owner, data); err == nil {
			t.Fatal("reused invalid attachment")
		}
	}
	reject()
	if err = os.Truncate(path, maxAttachmentBytes+1); err != nil {
		t.Fatal(err)
	}
	reject()
	if err = os.Remove(path); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(filepath.Dir(path), "linked")
	if err = os.WriteFile(other, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(other, path); err != nil {
		t.Fatal(err)
	}
	reject()
}

func TestAttachmentStoreRejectsLinkedDirectories(t *testing.T) {
	s := openVersions(t, t.TempDir())
	defer closeVersions(t, s)
	const owner = "sess-doc"
	other := t.TempDir()
	dir := filepath.Join(s.rootDir, owner)
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, filepath.Join(dir, "attachments")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, filepath.Join(s.rootDir, "alias")); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{owner, "alias", "../escape", " sess-doc"} {
		if _, _, err := s.StoreAttachment(id, []byte("data")); err == nil {
			t.Fatal(id)
		}
		if _, err := s.ReadAttachment(id, strings.Repeat("a", 64)); err == nil {
			t.Fatal(id)
		}
	}
	if entries, err := os.ReadDir(other); err != nil || len(entries) != 0 {
		t.Fatal("unexpected write to linked directory")
	}
}
