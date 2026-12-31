package toolchain

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestInheritedDependencyFallbackRunsAfterSystemTools(t *testing.T) {
	const fallback = "/runtime/dependencies/bin/fallback"
	const override = "/runtime/dependencies/bin/override"
	const explicit = "/pinned/bin"
	const regular = "/example/bin/fallback"
	const shims = "/home/test/.asdf/shims"
	inherited := strings.Join([]string{"/usr/bin", fallback, override, regular, shims, fallback}, string(os.PathListSeparator))
	got := filepath.SplitList(BuildCommandPath([]string{explicit}, inherited, "", false, nil))
	want := []string{explicit, override, regular, "/usr/bin", fallback, shims}
	if !slices.Equal(got, want) {
		t.Fatalf("command path = %q, want %q", got, want)
	}
	pinned := filepath.SplitList(BuildCommandPath([]string{fallback}, inherited, "", false, nil))
	if !slices.Equal(pinned, []string{fallback, override, regular, "/usr/bin", shims}) {
		t.Fatalf("explicit command path = %q", pinned)
	}
}
