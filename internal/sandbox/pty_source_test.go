package sandbox

import (
	"context"
	"errors"
	"runtime"
	"sync"
	"testing"
)

type holdSecondSpawn struct {
	Driver
	mu      sync.Mutex
	pending bool
	entered chan struct{}
	resume  chan struct{}
}

func (d *holdSecondSpawn) Prepare(ctx context.Context, spec ExecSpec) (*PreparedCmd, error) {
	d.mu.Lock()
	hold := d.pending
	d.pending = true
	d.mu.Unlock()
	if hold {
		close(d.entered)
		select {
		case <-d.resume:
		case <-ctx.Done():
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			return nil, context.Canceled
		}
	}
	return d.Driver.Prepare(ctx, spec)
}

func TestPTYReplacePromptHidesMissingAndForeignSessions(t *testing.T) {
	m := &PTYManager{sandboxed: newPTYRegistry()}
	s := &ptySession{id: "foreign", projectID: "project", source: PtySource{OwnerID: "other"}}
	if err := m.sandboxed.insertUnique(s.id, s); err != nil {
		t.Fatal(err)
	}
	in := PtySpawnInput{ProjectID: s.projectID, Profile: PtyProfileSandboxed, Source: PtySource{OwnerID: "chat"}}
	for _, id := range []string{"missing", s.id} {
		if _, err := m.ReplacePrompt(t.Context(), id, in); !errors.Is(err, ErrPTYNotFound) {
			t.Fatalf("replace %q: %v", id, err)
		}
	}
}

func TestPTYInputWinsDuringSourceChange(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix pty")
	}
	home := t.TempDir()
	policy, err := OpenPolicyStore(t.TempDir(), home)
	if err != nil {
		t.Fatal(err)
	}
	driver := &holdSecondSpawn{Driver: NewDefaultDriver(), entered: make(chan struct{}), resume: make(chan struct{})}
	m := NewPTYManager(PTYManagerConfig{UserHome: home, Policy: policy, Driver: driver})
	defer func() { _ = m.Close() }()
	first := PtySpawnInput{Cwd: t.TempDir(), ProjectID: "project", Profile: PtyProfileSandboxed, Source: PtySource{OwnerID: "chat"}}
	info, err := m.Spawn(t.Context(), first)
	if err != nil {
		t.Fatal(err)
	}
	second := first
	second.Cwd = t.TempDir()
	second.Source.Key = "linked"
	done := make(chan error, 1)
	go func() {
		_, changeErr := m.ReplacePrompt(t.Context(), info.SessionID, second)
		done <- changeErr
	}()
	select {
	case <-driver.entered:
	case err := <-done:
		t.Fatalf("early exit %v", err)
	}
	err = m.Write(info.SessionID, []byte("printf active"))
	close(driver.resume)
	if err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, ErrPTYWriteDenied) && !errors.Is(err, ErrPTYIsolation) {
		t.Fatalf("late switch %v", err)
	}
	got := m.ListAllLocal("project")
	if len(got) != 1 || !got[0].HasInput || got[0].SessionID != info.SessionID || !got[0].Running {
		t.Fatalf("lost original terminal: %v", got)
	}
}

func TestPTYLinkedSourceHidesAgentAccess(t *testing.T) {
	r := newPTYRegistry()
	s := &ptySession{id: "linked", source: PtySource{OwnerID: "chat", Key: "workspace"}, profile: PtyProfileSandboxed}
	if err := r.insertUnique(s.id, s); err != nil {
		t.Fatal(err)
	}
	v := AgentPTYView{sandboxed: r, writePolicy: func(context.Context, PtySessionInfo, []byte) error { t.Fatal("unexpected approval"); return nil }}
	if len(v.List("")) != 0 || s.outputProfile() != PtyLinkedOutput {
		t.Fatal("linked terminal visible")
	}
	if err := v.Write(t.Context(), s.id, []byte("x")); !errors.Is(err, ErrPTYWriteDenied) {
		t.Fatal(err)
	}
}

func TestPTYLinkedSourceRequiresScopedShell(t *testing.T) {
	cwd := t.TempDir()
	m := NewPTYManager(PTYManagerConfig{UserHome: t.TempDir()})
	defer func() { _ = m.Close() }()
	source := PtySource{OwnerID: "chat", Key: "linked"}
	for _, in := range []PtySpawnInput{
		{Cwd: cwd, Source: PtySource{Key: "linked"}},
		{Cwd: cwd, Source: source, Shell: "/bin/sh"},
		{Cwd: cwd, Source: source, Args: []string{"-l"}},
		{Cwd: cwd, Source: source, Profile: PtyProfileHostShell},
		{Cwd: cwd + " ", Source: source},
	} {
		if _, err := m.parseSpawnInput(in); !errors.Is(err, ErrPTYWriteDenied) {
			t.Fatalf("unexpected linked terminal result: %v", err)
		}
	}
}

func TestPTYLinkedSourceRequiresIsolation(t *testing.T) {
	if runtime.GOOS == "darwin" {
		return
	}
	layout, err := NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", t.TempDir())
	_, err = NewDefaultDriver().Prepare(t.Context(), ExecSpec{linkedPTY: true, Layout: layout, WorkDir: t.TempDir()})
	if !errors.Is(err, ErrPTYIsolation) {
		t.Fatal("linked terminal used an unisolated shell")
	}
}

func TestPTYConfirmCurrentDirectoryKeepsProcess(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix pty")
	}
	home := t.TempDir()
	policy, err := OpenPolicyStore(t.TempDir(), home)
	if err != nil {
		t.Fatal(err)
	}
	manager := NewPTYManager(PTYManagerConfig{UserHome: home, Policy: policy, Driver: NewDefaultDriver()})
	defer func() { _ = manager.Close() }()
	request := PtySpawnInput{Cwd: t.TempDir(), ProjectID: "project", Profile: PtyProfileSandboxed, Source: PtySource{OwnerID: "chat"}}
	original, err := manager.Spawn(t.Context(), request)
	if err != nil {
		t.Fatal(err)
	}
	selected, err := manager.ReplacePrompt(t.Context(), original.SessionID, request)
	if err != nil || selected.SessionID != original.SessionID || !selected.HasInput || !selected.Running || len(manager.ListAllLocal("")) != 1 {
		t.Fatalf("confirming the current directory should consume the hint and preserve the terminal: %v, %v", selected, err)
	}
	if _, err := manager.ReplacePrompt(t.Context(), original.SessionID, request); !errors.Is(err, ErrPTYWriteDenied) {
		t.Fatal("reused the same prompt")
	}
}
