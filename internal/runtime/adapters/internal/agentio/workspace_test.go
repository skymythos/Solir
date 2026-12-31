package agentio

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWorkspacePathRequiresRegularFileOrMissingLeaf(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "file"), []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := root.Close(); err != nil {
			t.Error(err)
		}
	})
	for path, want := range map[string]bool{
		"file": true, "new": true, ".": false, "link": false,
		"link/new": false, "missing/new": false, "file/new": false, "bad\x00path": false,
	} {
		if regularWorkspacePath(root, path) != want {
			t.Errorf("unexpected workspace access for %q", path)
		}
	}
}
