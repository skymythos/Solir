package adapters

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestRuntimePermissionMatrix(t *testing.T) {
	tools := PermissionRuntimes()
	if !slices.Equal(tools, []string{"codex", "claude", "agy"}) {
		t.Fatal(tools)
	}
	tools[0] = "unknown"
	if SupportsRunPermission("unknown") || !SupportsRunPermission("codex") {
		t.Fatal("permission roster changed")
	}
	dir := t.TempDir()
	for _, tool := range []string{"codex", "claude", "agy", "gemini", "unknown"} {
		t.Run(tool, func(t *testing.T) {
			for _, mode := range []string{"ask", "auto", "full", "unknown"} {
				testCommandScope(t, PermissionScope{ToolID: tool, Mode: mode, WorkDir: dir, Local: true})
			}
		})
	}
}

func testCommandScope(t *testing.T, s PermissionScope) {
	t.Helper()
	supported := s.ToolID == "codex" || s.ToolID == "claude" || s.ToolID == "agy"
	full := supported && s.Mode == "full"
	edit := supported && (s.Mode == "auto" || s.Mode == "full")
	file := filepath.Join(s.WorkDir, "guide.md")
	for _, check := range []struct {
		p    ApprovalPrompt
		want bool
	}{
		{ApprovalPrompt{Kind: "execute", Target: "make docs-check", VerifiedCommand: true}, full},
		{ApprovalPrompt{Kind: "command_execution", Target: "make docs-check", VerifiedCommand: true}, full},
		{ApprovalPrompt{Kind: "execute", Target: "make docs-check"}, false},
		{ApprovalPrompt{Kind: "tool_execution", Target: "make docs-check", VerifiedCommand: true}, false},
		{ApprovalPrompt{Kind: "execute", Target: "deploy", VerifiedCommand: true}, false},
		{ApprovalPrompt{Kind: "file_change", Target: file, VerifiedPath: file}, edit},
		{ApprovalPrompt{Kind: "read", Target: file, VerifiedPath: file}, edit},
		{ApprovalPrompt{Kind: "file_change", Target: file}, false},
	} {
		assertScopedDecision(t, s, check.p, check.want)
		constrained := s
		constrained.ReadOnly = true
		assertScopedDecision(t, constrained, check.p, false)
		constrained = s
		constrained.Local = false
		assertScopedDecision(t, constrained, check.p, false)
	}
}

func assertScopedDecision(t *testing.T, s PermissionScope, p ApprovalPrompt, want bool) {
	t.Helper()
	a := s.Assess(p)
	if a.Allows(p.ActionKind(), p.Target) != want || a.Allows("unrelated", p.Target) || a.Allows(p.ActionKind(), p.Target+"1") {
		t.Fatalf("%s/%s read-only=%t local=%t %v want %t got %v", s.ToolID, s.Mode, s.ReadOnly, s.Local, p, want, a)
	}
}

func TestRunPermissionWorkspacePath(t *testing.T) {
	dir := t.TempDir()
	link := filepath.Join(dir, "linked")
	if err := os.Symlink(t.TempDir(), link); err != nil {
		t.Fatal(err)
	}
	s := PermissionScope{ToolID: "claude", Local: true, Mode: "full", WorkDir: dir}
	for _, path := range []string{".env", "a/.env", "solir.yaml", "Solir.yaml", ".git/config", "missing/x", "linked/file", "linked/../README.md", "../etc", link, t.TempDir()} {
		assertScopedDecision(t, s, ApprovalPrompt{Kind: "edit", Target: path, VerifiedPath: path}, false)
	}
	assertScopedDecision(t, s, ApprovalPrompt{Kind: "edit", Target: "README.md", VerifiedPath: "./README.md"}, true)
}

func TestRunPermissionCoordinatorDispatch(t *testing.T) {
	p := ApprovalPrompt{Kind: "execute", Target: "dispatch", CoordinatorProject: "project"}
	s := PermissionScope{ToolID: "agy", Mode: "auto", Local: true, ReadOnly: true, DispatchGranted: true}
	assertScopedDecision(t, s, p, true)
	s.DispatchGranted = false
	assertScopedDecision(t, s, p, false)
	s.DispatchGranted = true
	s.ToolID = "claude"
	assertScopedDecision(t, s, p, false)
	dispatch := ApprovalPrompt{CoordinatorProject: "project", Kind: "tool_execution", Target: claudeDispatchTool}
	assertScopedDecision(t, s, dispatch, true)
	s.Mode = "full"
	assertScopedDecision(t, s, dispatch, true)
	s.ReadOnly = false
	assertScopedDecision(t, s, dispatch, false)
	s.ReadOnly = true
	dispatch.Target = "mcp__untrusted__project_dispatch_thread"
	assertScopedDecision(t, s, dispatch, false)
	s.ToolID = "agy"
	s.Mode = "ask"
	assertScopedDecision(t, s, p, false)
	s.Mode = "full"
	p.CoordinatorProject = ""
	p.VerifiedCommand = true
	assertScopedDecision(t, s, p, false)
}

func TestRunPermissionWorkerScope(t *testing.T) {
	p := RunPermission{Mode: "full", Target: "project", Revision: 2}
	turn := TurnRequest{ToolID: "codex", WorkDir: t.TempDir(), WorkerIsolationKey: "profile"}
	strict := turn
	p.Configure(&strict, "strict", WorkspaceScope{Mode: "write"})
	if strict.PermissionMode != "strict" || strict.SandboxMode != "read-only" || strict.ApprovalPolicy != "untrusted" {
		t.Fatal("strict host was bypassed")
	}
	keys := map[string]bool{}
	for _, permission := range []RunPermission{p, {Mode: "auto", Target: p.Target, Revision: 2}, {Mode: p.Mode, Target: "other", Revision: 2}, {Mode: p.Mode, Target: p.Target, Revision: 3}} {
		for _, workspace := range []string{"write", "read"} {
			candidate := turn
			permission.Configure(&candidate, "standard", WorkspaceScope{Mode: workspace})
			permission.ScopeWorker(&candidate)
			if keys[candidate.WorkerIsolationKey] {
				t.Fatal("reused worker across permission boundaries")
			}
			keys[candidate.WorkerIsolationKey] = true
		}
	}
}
