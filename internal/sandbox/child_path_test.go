package sandbox

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestChildPathSeparateMissingFromSymlink(t *testing.T) {
	base := t.TempDir()
	valid := filepath.Join(base, "valid")
	if err := os.Mkdir(valid, 0o700); err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(valid, "next")
	if !IsStrictChildPath(base, missing) || !errors.Is(CheckChildPath(base, missing), os.ErrNotExist) {
		t.Fatal("expected a missing descendant")
	}
	if err := CheckChildPath(base, valid); err != nil {
		t.Fatal(err)
	}
	for _, other := range []string{base, filepath.Dir(base), base + "-other"} {
		if IsStrictChildPath(base, other) || CheckChildPath(base, other) == nil {
			t.Fatalf("accepted %q", other)
		}
	}
	link := filepath.Join(base, "link")
	if err := os.Symlink(valid, link); err != nil {
		t.Fatal(err)
	}
	if err := CheckChildPath(base, filepath.Join(link, "absent")); err == nil || errors.Is(err, os.ErrNotExist) {
		t.Fatalf("allowed symbolic link: %v", err)
	}
}
