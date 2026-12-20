package statefile

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPrivateReplacementAndCleanup(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "nested")
	target := filepath.Join(dir, "file")
	if err := Write(target, []byte("executable"), 0o700); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(target)
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("script mode: %v %v", info, err)
	}
	if err := WriteJSON(target, map[string]bool{"ok": true}); err != nil {
		t.Fatal(err)
	}
	info, err = os.Stat(target)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("private mode: %v %v", info, err)
	}
	if err := Write(dir, []byte("bad"), 0o600); err == nil {
		t.Fatal("file replaced directory")
	}
	entries, err := os.ReadDir(filepath.Dir(dir))
	if err != nil || len(entries) != 1 {
		t.Fatalf("temporary files: %v %v", entries, err)
	}
}
