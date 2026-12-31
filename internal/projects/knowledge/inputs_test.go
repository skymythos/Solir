package knowledge

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func apply(t *testing.T, s Inputs, req Request) Result {
	t.Helper()
	got, err := s.Apply(req)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func stage(t *testing.T, s Inputs, name, content, prior string) string {
	t.Helper()
	item := Input{Path: name, Size: int64(len(content)), Revision: prior}
	id := apply(t, s, Request{Action: Prepare, Files: []Input{item}}).Batch
	apply(t, s, Request{Action: Append, Batch: id, Content: []byte(content)})
	return id
}

func TestCopiesPublishOnlyCompleteBatches(t *testing.T) {
	home := t.TempDir()
	s := NewInputs(home, new(sync.Mutex))
	files := []Input{{Path: "spec/one.txt", Size: 5}, {Path: "spec/two.png", Size: 2}, {Path: "empty.txt"}}
	batch := apply(t, s, Request{Action: Prepare, Files: files}).Batch
	req := Request{Action: Append, Batch: batch, Content: []byte("abc")}
	apply(t, s, req)
	if _, err := s.Apply(req); !errors.Is(err, ErrBatch) {
		t.Fatalf("duplicate append accepted: %v", err)
	}
	if _, err := s.Apply(Request{Action: Publish, Batch: batch}); !errors.Is(err, ErrBatch) {
		t.Fatalf("partial publish: %v", err)
	}
	if got := apply(t, s, Request{Action: List}); len(got.Files) != 0 {
		t.Fatalf("unpublished files visible: %v", got)
	}
	apply(t, s, Request{Action: Append, Batch: batch, Offset: 3, Content: []byte("de")})
	apply(t, s, Request{Action: Append, Batch: batch, Index: 1, Content: []byte{0, 127}})
	published := apply(t, s, Request{Action: Publish, Batch: batch}).Files
	if len(published) != 3 || published[1].Path != "spec/one.txt" {
		t.Fatalf("publication: %v", published)
	}
	reopened := NewInputs(home, new(sync.Mutex))
	if page := apply(t, reopened, Request{Action: Read, Files: published[1:2]}); page.Preview != "abcde" || page.Truncated {
		t.Fatal("unexpected text after reopening")
	}
	if page := apply(t, reopened, Request{Action: Read, Files: published[2:]}); !page.Binary {
		t.Fatal("binary file treated as text")
	}
	if _, err := reopened.Apply(Request{Action: Publish, Batch: batch}); err == nil {
		t.Fatal("batch published twice")
	}
	if got := apply(t, reopened, Request{Action: Remove, Files: published[1:]}); len(got.Files) != 1 {
		t.Fatal("folder removal changed a sibling")
	}
}

func TestCopiesCancelAndReplacementConflict(t *testing.T) {
	s := NewInputs(t.TempDir(), new(sync.Mutex))
	const path = "guide.md"
	publish := func(id string) []Input {
		return apply(t, s, Request{Action: Publish, Batch: id}).Files
	}
	files := publish(stage(t, s, path, "before", ""))
	before := files[0].Revision
	a := stage(t, s, path, "discarded", before)
	apply(t, s, Request{Action: Cancel, Batch: a})
	if p := apply(t, s, Request{Action: Read, Files: files}); p.Preview != "before" {
		t.Fatal("cancellation changed the existing file")
	}
	first := stage(t, s, path, "first", before)
	second := stage(t, s, path, "second", before)
	current := publish(second)
	for _, stale := range []Request{
		{Action: Publish, Batch: first},
		{Action: Read, Files: files},
		{Action: Remove, Files: files},
		{Action: Prepare, Files: []Input{{Path: path}}},
	} {
		if _, err := s.Apply(stale); !errors.Is(err, ErrConflict) {
			t.Fatalf("stale operation accepted: %+v, %v", stale, err)
		}
	}
	apply(t, s, Request{Action: Cancel, Batch: first})
	if p := apply(t, s, Request{Action: Read, Files: current}); p.Preview != "second" {
		t.Fatal("stale operation changed current version")
	}
	other := NewInputs(t.TempDir(), new(sync.Mutex))
	if _, err := other.Apply(Request{Action: Read, Files: current}); !errors.Is(err, ErrConflict) {
		t.Fatalf("other project read: %v", err)
	}
}

func TestCopiesLimitsAndNames(t *testing.T) {
	for _, path := range []string{"", "..", "/user", "../user", "a/../../b", ".env", "folder/.key", "node_modules/a", "foo\\bar", "a\nfoo"} {
		if err := validateBatch([]Input{{Path: path}}, nil); err == nil {
			t.Fatalf("unsafe file name %q", path)
		}
	}
	many := make([]Input, MaxFiles+1)
	for i := range many {
		many[i].Path = fmt.Sprintf("f%d/a.txt", i)
	}
	for _, batch := range [][]Input{
		many, many[:MaxFolders+1], {{Path: "big", Size: MaxFile + 1}},
		{{Path: "a", Size: MaxFile}, {Path: "b", Size: MaxFile}, {Path: "c", Size: MaxFile}, {Path: "d", Size: MaxFile}, {Path: "e", Size: MaxFile}},
		{{Path: "x"}, {Path: "X"}}, {{Path: "x"}, {Path: "x/y"}},
	} {
		if err := validateBatch(batch, nil); err == nil {
			t.Fatalf("invalid batch with %d entries", len(batch))
		}
	}
	if err := validateBatch(many[:MaxFolders], nil); err != nil {
		t.Fatal(err)
	}
}

func TestCopiesUTF8PagesAndCorruptIndex(t *testing.T) {
	s := NewInputs(t.TempDir(), new(sync.Mutex))
	text := strings.Repeat("x", inputPageSize-1) + "é next"
	batch := stage(t, s, "utf8.txt", text, "")
	files := apply(t, s, Request{Action: Publish, Batch: batch}).Files
	first := apply(t, s, Request{Action: Read, Files: files})
	next := apply(t, s, Request{Action: Read, Files: files, Offset: first.Next})
	if first.Binary || !first.Truncated || next.Truncated || !bytes.Equal([]byte(first.Preview+next.Preview), []byte(text)) {
		t.Fatal("UTF-8 page boundary lost content")
	}
	if err := os.WriteFile(filepath.Join(s.dir, "index.json"), []byte(`{"input":{"path":"input","revision":"../outside"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.List(); !errors.Is(err, ErrBatch) {
		t.Fatal("invalid metadata reached a storage path")
	}
}

func TestConcurrentReplacementHasOneWinner(t *testing.T) {
	s := NewInputs(t.TempDir(), new(sync.Mutex))
	initial := apply(t, s, Request{Action: Publish, Batch: stage(t, s, "note", "initial", "")}).Files[0]
	batches := []string{
		stage(t, s, initial.Path, "left", initial.Revision),
		stage(t, s, initial.Path, "right", initial.Revision),
	}
	type outcome struct {
		result Result
		err    error
	}
	start := make(chan struct{})
	done := make(chan outcome, len(batches))
	for _, batch := range batches {
		go func() {
			<-start
			saved, err := s.Apply(Request{Action: Publish, Batch: batch})
			done <- outcome{saved, err}
		}()
	}
	close(start)
	var conflicts int
	var winner []Input
	for range batches {
		x := <-done
		if errors.Is(x.err, ErrConflict) {
			conflicts++
			continue
		}
		if x.err != nil {
			t.Fatal(x.err)
		}
		winner = x.result.Files
	}
	if conflicts != 1 || len(winner) != 1 || winner[0].Revision == initial.Revision {
		t.Fatalf("expected one new revision and one conflict, got %+v and %d", winner, conflicts)
	}
	preview := apply(t, s, Request{Action: Read, Files: winner}).Preview
	if preview != "left" && preview != "right" {
		t.Fatalf("unexpected winning content %q", preview)
	}
}

func TestInstructionsRespectOnlyAnEntireSectionLine(t *testing.T) {
	standing := "Reserved: " + Heading + "\r\nThis still belongs to the instructions."
	content := standing + "\r\n" + Heading + "\r\nnew note"
	if got := DecisionContext(content); got != standing+"\n\n[Project notes]\nnew note" {
		t.Fatalf("instruction boundary changed: %q", got)
	}
	if err := CheckInstructions("", strings.Repeat("a", InstructionLimit)+"\n"+Heading+"\nnotes"); err != nil {
		t.Fatal(err)
	}
	if err := CheckInstructions("", strings.Repeat("a", InstructionLimit+1)); err == nil {
		t.Fatal("excess instruction accepted")
	}
}

func TestGoalIsIndependentOfInstructionsAndNotes(t *testing.T) {
	const goal = "Release the app\n" + Heading + "\nthen report back."
	rules := strings.Repeat("b", InstructionLimit)
	content := Goal(goal) + "\n\n" + rules + "\n\n" + Heading + "\n\nLast decision"
	if err := CheckInstructions("", content); err != nil {
		t.Fatal(err)
	}
	if got := DecisionContext(content); got != "[Project goal]\n"+goal+"\n\n"+rules+"\n\n[Project notes]\nLast decision" {
		t.Fatalf("goal, instructions or notes were lost, length %d", len(got))
	}
	if err := CheckInstructions(content, Goal(strings.Repeat("a", GoalLimit+1))); err == nil {
		t.Fatal("overlong goal accepted")
	}
	if got := DecisionContext("Legacy instructions."); got != "Legacy instructions." {
		t.Fatal(got)
	}
}
