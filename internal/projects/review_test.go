package projects

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeReviewFile(t *testing.T, dir, path, contents string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, path), []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
}

func oneReviewPatch(t *testing.T, dir string, opts ReviewOptions) string {
	t.Helper()
	files, err := ReviewChanges(t.Context(), dir, "", opts)
	if err != nil || len(files) != 1 || files[0].Added != 1 || files[0].Deleted != 1 {
		t.Fatalf("%+v: %+v %v", opts, files, err)
	}
	return files[0].Patch
}

func TestReviewMixedIndex(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	const path = "a b.txt"
	writeReviewFile(t, dir, path, "first\n")
	runWorktreeTestGit(t, dir, "add", path)
	runWorktreeTestGit(t, dir, "commit", "-m", "add file with spaces")
	writeReviewFile(t, dir, path, "index\n")
	runWorktreeTestGit(t, dir, "add", path)
	writeReviewFile(t, dir, path, "working diff --git with trailing spaces   \n")
	staged := oneReviewPatch(t, dir, ReviewOptions{Source: "staged"})
	unstaged := oneReviewPatch(t, dir, ReviewOptions{Source: "unstaged"})
	if !strings.Contains(staged, "-first\n+index\n") || !strings.Contains(unstaged, "-index\n+working diff --git with trailing spaces   \n") {
		t.Fatalf("staged=%q unstaged=%q", staged, unstaged)
	}
	if err := GitStageUnstage(t.Context(), dir, nil, true, false, unstaged); err != nil {
		t.Fatal(err)
	}
	if err := GitStageUnstage(t.Context(), dir, nil, false, false, unstaged); err != nil {
		t.Fatal(err)
	}
	if now := oneReviewPatch(t, dir, ReviewOptions{Source: "staged"}); now != staged {
		t.Fatalf("wrong index %q", now)
	}
	_, files := CollectWorktreeDiff(t.Context(), dir, "")
	if len(files) != 1 || !strings.Contains(files[0].Patch, "+working") {
		t.Fatalf("default diff: %v", files)
	}
}

func TestReviewSourcesAndOptions(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	runWorktreeTestGit(t, dir, "switch", "-c", "topic")
	writeReviewFile(t, dir, "app.txt", "branch\n")
	runWorktreeTestGit(t, dir, "commit", "-am", "topic")
	writeReviewFile(t, dir, "app.txt", "branch  \n")
	writeReviewFile(t, dir, "new.txt", "untracked\n")
	writeReviewFile(t, dir, ".env", "private\n")
	patch := oneReviewPatch(t, dir, ReviewOptions{Source: "branch", BaseBranch: "main"})
	if !strings.Contains(patch, "-v1\n+branch\n") {
		t.Fatal(patch)
	}
	files, err := ReviewChanges(t.Context(), dir, "", ReviewOptions{Source: "unstaged", IgnoreWhitespace: true})
	if err != nil || len(files) != 1 || files[0].Path != "new.txt" {
		t.Fatalf("wrong untracked set: %v %v", files, err)
	}
	for _, opts := range []ReviewOptions{{Source: "unknown"}, {Source: "staged", BaseBranch: "main"}, {Source: "branch", BaseBranch: "--output=x"}, {Source: "branch", BaseBranch: "main~1"}, {Source: "branch", BaseBranch: "main@{0}"}} {
		if _, err := ReviewChanges(t.Context(), dir, "", opts); err == nil {
			t.Fatalf("accepted invalid %+v", opts)
		}
	}
}

func TestReviewFullContextAndAttribution(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	body := "start\na\nb\nc\nd\ne\nf\nlast\n"
	writeReviewFile(t, dir, "app.txt", body)
	runWorktreeTestGit(t, dir, "commit", "-am", "more context")
	changed := strings.Replace(body, "e\n", "new\n", 1)
	writeReviewFile(t, dir, "app.txt", changed)
	patch := oneReviewPatch(t, dir, ReviewOptions{Source: "working", FullContext: true})
	if !strings.Contains(patch, " start\n") {
		t.Fatal(patch)
	}
	spans, err := FileAttribution(t.Context(), dir, "app.txt", []byte(changed))
	if err != nil || len(spans) != 3 || spans[0].Summary != "more context" || spans[1].StartLine != 6 || strings.Trim(spans[1].CommitID, "0") != "" || spans[2].Author != "Solir Test" {
		t.Fatalf("blame=%+v err=%v", spans, err)
	}
	if _, err = FileAttribution(t.Context(), dir, "../app.txt", nil); err == nil {
		t.Fatal("out of root attribution")
	}
}

func TestReviewChangeOneHunkOnly(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	const path = "app.txt"
	lines := "one\n2\n3\n4\n5\n6\n7\n8\n9\nten\n"
	writeReviewFile(t, dir, path, lines)
	runWorktreeTestGit(t, dir, "commit", "-am", "two separated hunks")
	updated := strings.Replace(strings.Replace(lines, "one", "ONE", 1), "ten", "TEN", 1)
	writeReviewFile(t, dir, path, updated)
	patch := func(source string) string {
		files, err := ReviewChanges(t.Context(), dir, "", ReviewOptions{Source: source})
		if err != nil || len(files) != 1 {
			t.Fatalf("%+v %v", files, err)
		}
		return files[0].Patch
	}
	whole := patch("unstaged")
	first := whole[:strings.LastIndex(whole, "\n@@ ")+1]
	for _, candidate := range []string{whole, strings.Replace(first, "+ONE", "+unexpected", 1)} {
		if err := ChangeHunk(t.Context(), dir, HunkAction{"discard", path, candidate}); err == nil {
			t.Fatal("accepted stale or composite patch")
		}
	}
	if err := ChangeHunk(t.Context(), dir, HunkAction{"stage", path, first}); err != nil {
		t.Fatal(err)
	}
	staged := patch("staged")
	if strings.Contains(staged, "TEN") || !strings.Contains(staged, "ONE") {
		t.Fatal(staged)
	}
	if err := ChangeHunk(t.Context(), dir, HunkAction{"unstage", path, staged}); err != nil {
		t.Fatal(err)
	}
	if err := ChangeHunk(t.Context(), dir, HunkAction{"discard", path, first}); err != nil {
		t.Fatal(err)
	}
	if err := ChangeHunk(t.Context(), dir, HunkAction{"discard", path, first}); err == nil {
		t.Fatal("accepted duplicate discard")
	}
	if result := patch("unstaged"); !strings.Contains(result, "+TEN") || strings.Contains(result, "+ONE") {
		t.Fatal(result)
	}
	if staged := runWorktreeTestGit(t, dir, "diff", "--cached"); staged != "" {
		t.Fatal(staged)
	}
}

func TestReviewPathsUseLiteralNames(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	writeReviewFile(t, dir, "app.txt", "modified\n")
	writeReviewFile(t, dir, "*.txt", "created\n")
	paths := []string{"*.txt"}
	if err := GitStageUnstage(t.Context(), dir, paths, true, false, ""); err != nil {
		t.Fatal(err)
	}
	if got := runWorktreeTestGit(t, dir, "diff", "--cached", "--name-only"); got != "*.txt\n" {
		t.Fatal(got)
	}
	if err := GitStageUnstage(t.Context(), dir, paths, false, false, ""); err != nil {
		t.Fatal(err)
	}
	if err := GitDiscard(t.Context(), dir, paths, true); err != nil {
		t.Fatal(err)
	}
	if got := runWorktreeTestGit(t, dir, "diff"); !strings.Contains(got, "+modified") {
		t.Fatal(got)
	}
}

func TestReviewUntrackedRoundTrip(t *testing.T) {
	dir, dest := t.TempDir(), t.TempDir()
	setupWorktreeTestRepo(t, dir)
	setupWorktreeTestRepo(t, dest)
	for path, contents := range map[string]string{
		"empty.txt":           "",
		"blank.txt":           "\n\n",
		"a b.txt":             "one\n\n\n",
		"quotes \"here\".txt": "first\r\nlast",
		"demo.sh":             "SOLIR_PATCH\n... (truncated)\n",
		"tab\there.txt":       "a\r\nb\r\n\r\n",
	} {
		writeReviewFile(t, dir, path, contents)
		if err := os.Chmod(filepath.Join(dir, path), 0o700); err != nil {
			t.Fatal(err)
		}
		patch, lines := readUntrackedPreview(dir, path, false)
		want := strings.Count(contents, "\n")
		if contents != "" && !strings.HasSuffix(contents, "\n") {
			want++
		}
		if lines != want {
			t.Fatalf("%q incorrect count %d", path, lines)
		}
		if _, err := reviewGit(t.Context(), dest, []byte(patch), "apply", "--whitespace=nowarn", "-"); err != nil {
			t.Fatalf("%v: %q", err, patch)
		}
		actual, mode, ok := untrackedSource(dest, path)
		if !ok || actual != contents || mode != "100755" {
			t.Fatalf("%q expected %q executable, got %q (%s)", path, contents, actual, mode)
		}
	}
}

func TestReviewContextPath(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	writeReviewFile(t, dir, "app.txt", "tracked\n")
	writeReviewFile(t, dir, "*.txt", "literal\n")
	writeReviewFile(t, dir, "other.txt", "other\n")
	opts := ReviewOptions{Source: "unstaged", FullContext: true}
	for _, path := range []string{"app.txt", "*.txt"} {
		opts.ContextPath = path
		files, err := ReviewChanges(t.Context(), dir, "", opts)
		if err != nil || len(files) != 1 || files[0].Path != path {
			t.Fatalf("read %q %v, %v", path, files, err)
		}
	}
	for _, path := range []string{"../other", ".git/config", "missing", ":(glob)*", ".", "/abs"} {
		opts.ContextPath = path
		if _, err := ReviewChanges(t.Context(), dir, "", opts); err == nil {
			t.Fatalf("unexpected context for %q", path)
		}
	}
}

func TestReviewUntrackedExpansion(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	contents := strings.Repeat("line\n", 123)
	writeReviewFile(t, dir, "long.txt", contents)
	short, err := ReviewChanges(t.Context(), dir, "", ReviewOptions{Source: "working"})
	if err != nil || len(short) != 1 || short[0].Added != 123 || !strings.HasSuffix(short[0].Patch, "\n... (truncated)") {
		t.Fatalf("preview %v %v", short, err)
	}
	full, err := ReviewChanges(t.Context(), dir, "", ReviewOptions{Source: "working", FullContext: true})
	if err != nil || len(full) != 1 || !strings.HasSuffix(full[0].Patch, strings.Repeat("+line\n", 123)) {
		t.Fatalf("full %v %v", full, err)
	}
}

func TestReviewGeneratedAttributes(t *testing.T) {
	dir := t.TempDir()
	setupWorktreeTestRepo(t, dir)
	writeReviewFile(t, dir, ".gitattributes", "*.pb.go linguist-generated\n*.js linguist-generated=true\nmanual.js -linguist-generated\nold.js linguist-generated=false\n")
	files := []DiffFile{{Path: "app.ts"}, {Path: "file name.pb.go"}, {Path: "source.js"}, {Path: "manual.js"}, {Path: "old.js"}}
	MarkGeneratedChanges(t.Context(), dir, files)
	for i, want := range []bool{false, true, true, false, false} {
		if files[i].Generated != want {
			t.Fatalf("generated flag for %s = %v", files[i].Path, files[i].Generated)
		}
	}
	missing := []DiffFile{{Path: "file.pb.go"}}
	MarkGeneratedChanges(t.Context(), t.TempDir(), missing)
	if missing[0].Generated {
		t.Fatal("inferred a generated file with no attributes")
	}
}
