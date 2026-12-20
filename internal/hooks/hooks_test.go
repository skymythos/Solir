package hooks

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"go.uber.org/goleak"
)

func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

type spySandboxDriver struct {
	inner        sandbox.Driver
	prepareCalls atomic.Int32
}

func newSpySandboxDriver() *spySandboxDriver {
	return &spySandboxDriver{inner: sandbox.NewDefaultDriver()}
}

func (d *spySandboxDriver) Kind() sandbox.DriverKind {
	return d.inner.Kind()
}

func (d *spySandboxDriver) Prepare(ctx context.Context, spec sandbox.ExecSpec) (*sandbox.PreparedCmd, error) {
	d.prepareCalls.Add(1)
	return d.inner.Prepare(ctx, spec)
}

func TestAllFourteenHookLifecycleEvents(t *testing.T) {
	expected := []struct {
		kind clefpb.HookEventKind
		name string
	}{
		{clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_MODEL_REQUEST, "preModelRequest"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_POST_MODEL_REQUEST, "postModelRequest"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE, "preToolUse"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST, "permissionRequest"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_POST_TOOL_USE, "postToolUse"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_COMPACT, "preCompact"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT, "postCompact"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_START, "sessionStart"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_SESSION_END, "sessionEnd"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT, "userPromptSubmit"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_START, "subagentStart"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_SUBAGENT_STOP, "subagentStop"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_STOP, "stop"},
		{clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT, "interrupt"},
	}

	all := allHookEvents
	if len(all) != 14 {
		t.Fatalf("expected 14 hook events, got %d", len(all))
	}
	for i, tc := range expected {
		if all[i] != tc.kind {
			t.Fatalf("index %d: expected %v, got %v", i, tc.kind, all[i])
		}
		if gotName := HookEventKindName(tc.kind); gotName != tc.name {
			t.Fatalf("HookEventKindName(%v) = %q, want %q", tc.kind, gotName, tc.name)
		}
		parsed, ok := ParseHookEventName(tc.name)
		if !ok || parsed != tc.kind {
			t.Fatalf("ParseHookEventName(%q) = (%v, %v), want (%v, true)", tc.name, parsed, ok, tc.kind)
		}
	}

	variants := map[string]clefpb.HookEventKind{
		"PreToolUse":                   clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE,
		"pre_tool_use":                 clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE,
		"pre-tool-use":                 clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE,
		"HOOK_EVENT_KIND_POST_COMPACT": clefpb.HookEventKind_HOOK_EVENT_KIND_POST_COMPACT,
		"UserPromptSubmit":             clefpb.HookEventKind_HOOK_EVENT_KIND_USER_PROMPT_SUBMIT,
	}
	for input, want := range variants {
		got, ok := ParseHookEventName(input)
		if !ok || got != want {
			t.Fatalf("ParseHookEventName(%q) = (%v, %v), want (%v, true)", input, got, ok, want)
		}
	}

	for _, bad := range []string{"", "unknownEvent", "HOOK_EVENT_KIND_UNSPECIFIED"} {
		if _, ok := ParseHookEventName(bad); ok {
			t.Fatalf("expected ParseHookEventName(%q) to fail", bad)
		}
	}
}

func TestParserYAMLAndJSONAndImportedHooks(t *testing.T) {
	projectDir := t.TempDir()
	yamlContent := `
version: 1
workspace:
  setup: echo setup

hooks:
  - id: yaml-pre-tool
    name: YAML Pre Tool # trailing comment
    event: preToolUse
    command: /bin/sh
    args:
      - -c
      - "echo 'hello # not comment'"
    matcher: "bash.*"
    enabled: true
    timeout_ms: 4200
  - id: yaml-flow-args
    event: postToolUse
    command: /bin/echo
    args: ["first", "second, third", 'it''s']
    enabled: false
  - id: yaml-default-enabled
    event: sessionStart
    command: /bin/echo
    args: []

other_section:
  ignored: true
`
	yamlPath := filepath.Join(projectDir, "solir.yaml")
	if err := os.WriteFile(yamlPath, []byte(yamlContent), 0o600); err != nil {
		t.Fatal(err)
	}

	defs, cfgPath, err := LoadProjectHooks("proj-1", projectDir)
	if err != nil {
		t.Fatalf("LoadProjectHooks YAML: %v", err)
	}
	if cfgPath != yamlPath {
		t.Fatalf("configPath = %q, want %q", cfgPath, yamlPath)
	}
	if len(defs) != 3 {
		t.Fatalf("expected 3 YAML hooks, got %d", len(defs))
	}

	h0 := defs[0]
	if h0.ID != "yaml-pre-tool" || h0.Name != "YAML Pre Tool" || h0.Event != clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE {
		t.Fatalf("unexpected h0 metadata: %+v", h0)
	}
	if !slices.Equal(h0.Args, []string{"-c", "echo 'hello # not comment'"}) {
		t.Fatalf("unexpected h0 args: %#v", h0.Args)
	}
	if h0.Matcher != "bash.*" || !h0.Enabled || h0.TimeoutMs != 4200 || h0.Managed {
		t.Fatalf("unexpected h0 settings: %+v", h0)
	}
	wantHash := ComputeHookContentSHA256(h0.Event, h0.Command, h0.Args, h0.Matcher)
	if h0.ContentSHA256 != wantHash {
		t.Fatalf("ContentSHA256 = %q, want %q", h0.ContentSHA256, wantHash)
	}

	h1 := defs[1]
	if !slices.Equal(h1.Args, []string{"first", "second, third", "it's"}) || h1.Enabled {
		t.Fatalf("unexpected h1: %+v", h1)
	}

	h2 := defs[2]
	if !h2.Enabled || h2.Name != "yaml-default-enabled" || len(h2.Args) != 0 {
		t.Fatalf("unexpected h2 defaults: %+v", h2)
	}

	jsonDir := t.TempDir()
	jsonContent := `{
  "hooks": [
    {
      "id": "json-stop",
      "name": "JSON Stop Hook",
      "event": "stop",
      "command": "/bin/echo",
      "args": ["done"],
      "matcher": "*",
      "timeout_ms": 3000
    }
  ]
}`
	jsonPath := filepath.Join(jsonDir, "solir.json")
	if err := os.WriteFile(jsonPath, []byte(jsonContent), 0o600); err != nil {
		t.Fatal(err)
	}
	jsonDefs, jsonCfgPath, err := LoadProjectHooks("proj-2", jsonDir)
	if err != nil {
		t.Fatalf("LoadProjectHooks JSON: %v", err)
	}
	if jsonCfgPath != jsonPath || len(jsonDefs) != 1 || jsonDefs[0].ID != "json-stop" || !jsonDefs[0].Enabled {
		t.Fatalf("unexpected JSON hooks: path=%q defs=%+v", jsonCfgPath, jsonDefs)
	}

	solirHome := t.TempDir()
	metaDir := filepath.Join(solirHome, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		t.Fatal(err)
	}
	importedJSON := `{
  "hooks": [
    {
      "id": "claude-global",
      "event": "PreToolUse",
      "command": "/bin/echo",
      "args": ["claude"],
      "source_path": "/imported/.claude/settings.json"
    },
    {
      "id": "codex-proj2",
      "event": "postToolUse",
      "command": "/bin/echo",
      "args": ["codex"],
      "project_id": "proj-2"
    }
  ]
}`
	if err := os.WriteFile(filepath.Join(metaDir, "imported_hooks.json"), []byte(importedJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	impProj1, err := LoadImportedHooks(solirHome, "proj-1")
	if err != nil {
		t.Fatalf("LoadImportedHooks proj-1: %v", err)
	}
	if len(impProj1) != 1 || impProj1[0].ID != "claude-global" || impProj1[0].Managed {
		t.Fatalf("unexpected imported hooks for proj-1: %+v", impProj1)
	}
	if impProj1[0].SourcePath != "/imported/.claude/settings.json" {
		t.Fatalf("expected preserved source_path, got %q", impProj1[0].SourcePath)
	}

	impProj2, err := LoadImportedHooks(solirHome, "proj-2")
	if err != nil {
		t.Fatalf("LoadImportedHooks proj-2: %v", err)
	}
	if len(impProj2) != 2 {
		t.Fatalf("expected 2 imported hooks for proj-2, got %d", len(impProj2))
	}
}

func TestEngineFailClosedUntrustedModifiedAndRevoked(t *testing.T) {
	solirHome := t.TempDir()
	projectDir := t.TempDir()
	userHome := t.TempDir()
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ledger, err := auth.OpenTrustLedger(solirHome)
	if err != nil {
		t.Fatal(err)
	}

	yamlV1 := `
hooks:
  - id: pre-echo
    name: Pre Echo
    event: preToolUse
    command: /bin/sh
    args:
      - -c
      - "cat; printf '|%s|%s' \"$SOLIR_HOOK_ID\" \"$SOLIR_HOOK_EVENT\""
    matcher: "bash"
    timeout_ms: 5000
`
	yamlPath := filepath.Join(projectDir, "solir.yaml")
	if err := os.WriteFile(yamlPath, []byte(yamlV1), 0o600); err != nil {
		t.Fatal(err)
	}

	spy := newSpySandboxDriver()
	eng := NewEngine(EngineConfig{
		SolirHome: solirHome,
		Ledger:    ledger,
		Driver:    spy,
		Layout:    layout,
		UserHome:  userHome,
	})

	entries, cfgPath, err := eng.ListHooks("proj-a", projectDir)
	if err != nil {
		t.Fatalf("ListHooks: %v", err)
	}
	if cfgPath != yamlPath || len(entries) != 1 {
		t.Fatalf("unexpected entries: path=%q entries=%+v", cfgPath, entries)
	}
	if entries[0].GetTrustStatus() != clefpb.HookTrustStatus_HOOK_TRUST_STATUS_UNTRUSTED {
		t.Fatalf("expected UNTRUSTED, got %v", entries[0].GetTrustStatus())
	}

	blockedResp, err := eng.TestHook(context.Background(), "proj-a", projectDir, "pre-echo", `{"tool":"bash"}`)
	if err != nil {
		t.Fatalf("TestHook untrusted: %v", err)
	}
	if blockedResp.GetExecuted() || !blockedResp.GetBlockedUntrusted() || blockedResp.GetExitCode() != -1 {
		t.Fatalf("expected fail-closed untrusted block, got %+v", blockedResp)
	}
	if blockedResp.GetStderr() != BlockedUntrustedStderr {
		t.Fatalf("stderr = %q, want %q", blockedResp.GetStderr(), BlockedUntrustedStderr)
	}
	if spy.prepareCalls.Load() != 0 {
		t.Fatalf("driver.Prepare must not be called for untrusted hook, got %d calls", spy.prepareCalls.Load())
	}

	if _, err := ledger.SetTrust(
		entries[0].GetId(),
		auth.TrustKindLifecycleHook,
		entries[0].GetSourcePath(),
		entries[0].GetContentSha256(),
		true,
		nil,
	); err != nil {
		t.Fatalf("SetTrust: %v", err)
	}

	entriesTrusted, _, err := eng.ListHooks("proj-a", projectDir)
	if err != nil {
		t.Fatalf("ListHooks trusted: %v", err)
	}
	if entriesTrusted[0].GetTrustStatus() != clefpb.HookTrustStatus_HOOK_TRUST_STATUS_TRUSTED {
		t.Fatalf("expected TRUSTED, got %v", entriesTrusted[0].GetTrustStatus())
	}

	okResp, err := eng.TestHook(context.Background(), "proj-a", projectDir, "pre-echo", `{"tool":"bash"}`)
	if err != nil {
		t.Fatalf("TestHook trusted: %v", err)
	}
	if !okResp.GetExecuted() || okResp.GetBlockedUntrusted() || okResp.GetExitCode() != 0 {
		t.Fatalf("expected trusted hook execution success, got %+v", okResp)
	}
	wantOut := `{"tool":"bash"}|pre-echo|preToolUse`
	if okResp.GetStdout() != wantOut {
		t.Fatalf("stdout = %q, want %q", okResp.GetStdout(), wantOut)
	}
	if spy.prepareCalls.Load() != 1 {
		t.Fatalf("expected 1 driver.Prepare call, got %d", spy.prepareCalls.Load())
	}

	yamlV2 := strings.ReplaceAll(yamlV1, `SOLIR_HOOK_EVENT`, `TAMPERED_VAR`)
	if err := os.WriteFile(yamlPath, []byte(yamlV2), 0o600); err != nil {
		t.Fatal(err)
	}

	reloaded, _, err := eng.Reload("proj-a", projectDir)
	if err != nil {
		t.Fatalf("Reload modified: %v", err)
	}
	if reloaded[0].GetTrustStatus() != clefpb.HookTrustStatus_HOOK_TRUST_STATUS_MODIFIED {
		t.Fatalf("expected MODIFIED after file edit, got %v", reloaded[0].GetTrustStatus())
	}

	modResp, err := eng.TestHook(context.Background(), "proj-a", projectDir, "pre-echo", `{}`)
	if err != nil {
		t.Fatalf("TestHook modified: %v", err)
	}
	if modResp.GetExecuted() || !modResp.GetBlockedUntrusted() || modResp.GetExitCode() != -1 {
		t.Fatalf("expected fail-closed block for modified hook, got %+v", modResp)
	}
	if spy.prepareCalls.Load() != 1 {
		t.Fatalf("driver.Prepare must not be called for modified hook, got %d calls", spy.prepareCalls.Load())
	}

	if err := os.WriteFile(yamlPath, []byte(yamlV1), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ledger.SetTrust(
		entries[0].GetId(),
		auth.TrustKindLifecycleHook,
		entries[0].GetSourcePath(),
		entries[0].GetContentSha256(),
		false,
		nil,
	); err != nil {
		t.Fatalf("revoke trust: %v", err)
	}
	revokedEntries, _, err := eng.Reload("proj-a", projectDir)
	if err != nil {
		t.Fatalf("Reload revoked: %v", err)
	}
	if revokedEntries[0].GetTrustStatus() != clefpb.HookTrustStatus_HOOK_TRUST_STATUS_UNTRUSTED {
		t.Fatalf("expected revoked hook mapped to UNTRUSTED, got %v", revokedEntries[0].GetTrustStatus())
	}
	revResp, err := eng.TestHook(context.Background(), "proj-a", projectDir, "pre-echo", `{}`)
	if err != nil {
		t.Fatalf("TestHook revoked: %v", err)
	}
	if !revResp.GetBlockedUntrusted() || spy.prepareCalls.Load() != 1 {
		t.Fatalf("expected revoked hook blocked without execution, got %+v calls=%d", revResp, spy.prepareCalls.Load())
	}
}

func TestEngineDispatchManagedExitCodeAndOutputBounds(t *testing.T) {
	solirHome := t.TempDir()
	projectDir := t.TempDir()
	userHome := t.TempDir()
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ledger, err := auth.OpenTrustLedger(solirHome)
	if err != nil {
		t.Fatal(err)
	}

	yamlContent := `
hooks:
  - id: managed-audit
    event: preToolUse
    command: /bin/echo
    args: ["spoof-attempt"]
  - id: untrusted-hook
    event: preToolUse
    command: /bin/echo
    args: ["should-never-run"]
    matcher: "bash.*"
  - id: trusted-nonzero
    event: preToolUse
    command: /bin/sh
    args:
      - -c
      - "printf '0123456789abcdef0123456789abcdef'; printf 'boom' >&2; exit 7"
    matcher: "bash.*"
  - id: disabled-hook
    event: preToolUse
    command: /bin/echo
    args: ["disabled"]
    enabled: false
  - id: nonmatching-hook
    event: preToolUse
    command: /bin/echo
    args: ["other-tool"]
    matcher: "^read_file$"
`
	if err := os.WriteFile(filepath.Join(projectDir, "solir.yaml"), []byte(yamlContent), 0o600); err != nil {
		t.Fatal(err)
	}

	managedAudit := managedHook(
		"managed-audit",
		"Managed Audit Logger",
		clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE,
		"/bin/echo",
		[]string{"managed-ok"},
		"bash.*",
		5000,
	)

	spy := newSpySandboxDriver()
	eng := NewEngine(EngineConfig{
		SolirHome:      solirHome,
		Ledger:         ledger,
		Driver:         spy,
		Layout:         layout,
		UserHome:       userHome,
		ManagedHooks:   []HookDefinition{managedAudit},
		MaxOutputBytes: 16,
	})

	entries, _, err := eng.ListHooks("proj-b", projectDir)
	if err != nil {
		t.Fatalf("ListHooks: %v", err)
	}
	if len(entries) != 5 {
		t.Fatalf("expected 5 merged hooks (managed wins collision), got %d", len(entries))
	}
	if entries[0].GetId() != "managed-audit" || entries[0].GetTrustStatus() != clefpb.HookTrustStatus_HOOK_TRUST_STATUS_MANAGED {
		t.Fatalf("expected managed-audit with MANAGED status, got %+v", entries[0])
	}
	if entries[0].GetCommand() != "/bin/echo" || !slices.Equal(entries[0].GetArgs(), []string{"managed-ok"}) {
		t.Fatalf("untrusted config must not overwrite managed hook: %+v", entries[0])
	}

	for _, entry := range entries {
		if entry.GetId() == "trusted-nonzero" {
			if _, err := ledger.SetTrust(
				entry.GetId(),
				auth.TrustKindLifecycleHook,
				entry.GetSourcePath(),
				entry.GetContentSha256(),
				true,
				nil,
			); err != nil {
				t.Fatalf("SetTrust trusted-nonzero: %v", err)
			}
		}
	}

	results, err := eng.Dispatch(
		context.Background(),
		"proj-b",
		projectDir,
		clefpb.HookEventKind_HOOK_EVENT_KIND_PRE_TOOL_USE,
		"bash_exec",
		`{"cmd":"ls"}`,
	)
	if err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	if len(results) != 3 {
		t.Fatalf("expected 3 dispatch results (managed + blocked untrusted + trusted nonzero), got %d: %+v", len(results), results)
	}
	if spy.prepareCalls.Load() != 2 {
		t.Fatalf("expected exactly 2 driver.Prepare calls, got %d", spy.prepareCalls.Load())
	}

	if !results[0].GetExecuted() || results[0].GetExitCode() != 0 || strings.TrimSpace(results[0].GetStdout()) != "managed-ok" {
		t.Fatalf("unexpected managed result: %+v", results[0])
	}
	if results[1].GetHookId() != "untrusted-hook" || results[1].GetExecuted() || !results[1].GetBlockedUntrusted() {
		t.Fatalf("expected untrusted-hook blocked in Dispatch, got %+v", results[1])
	}
	if results[2].GetHookId() != "trusted-nonzero" || !results[2].GetExecuted() || results[2].GetExitCode() != 7 {
		t.Fatalf("expected exit code 7 from trusted-nonzero, got %+v", results[2])
	}
	if len(results[2].GetStdout()) != 16 || results[2].GetStdout() != "0123456789abcdef" {
		t.Fatalf("expected stdout truncated to 16 bytes, got %q (len=%d)", results[2].GetStdout(), len(results[2].GetStdout()))
	}
	if results[2].GetStderr() != "boom" {
		t.Fatalf("expected stderr 'boom', got %q", results[2].GetStderr())
	}
}

func TestEngineImportedHookFailClosedTimeoutAndDirectTamperDetection(t *testing.T) {
	solirHome := t.TempDir()
	projectDir := t.TempDir()
	userHome := t.TempDir()
	layout, err := sandbox.NewLayout(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ledger, err := auth.OpenTrustLedger(solirHome)
	if err != nil {
		t.Fatal(err)
	}

	metaDir := filepath.Join(solirHome, "meta")
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		t.Fatal(err)
	}
	importedJSON := `[
  {
    "id": "imported-claude-hook",
    "event": "sessionStart",
    "command": "/bin/echo",
    "args": ["from-imported"]
  }
]`
	if err := os.WriteFile(filepath.Join(metaDir, "imported_hooks.json"), []byte(importedJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	yamlPath := filepath.Join(projectDir, "solir.yaml")
	yamlV1 := "hooks:\n- id: fast-or-slow\n  event: stop\n  command: /bin/sh\n  args: [\"-c\", \"echo ok\"]\n  timeout_ms: 150\n"
	if err := os.WriteFile(yamlPath, []byte(yamlV1), 0o600); err != nil {
		t.Fatal(err)
	}

	spy := newSpySandboxDriver()
	eng := NewEngine(EngineConfig{
		SolirHome: solirHome,
		Ledger:    ledger,
		Driver:    spy,
		Layout:    layout,
		UserHome:  userHome,
	})

	entries, _, err := eng.ListHooks("proj-c", projectDir)
	if err != nil {
		t.Fatalf("ListHooks: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 hooks (1 project + 1 imported), got %d", len(entries))
	}

	var importedEntry, projectEntry *clefpb.HookEntry
	for _, e := range entries {
		if e.GetId() == "imported-claude-hook" {
			importedEntry = e
		}
		if e.GetId() == "fast-or-slow" {
			projectEntry = e
		}
	}
	if importedEntry == nil || importedEntry.GetTrustStatus() != clefpb.HookTrustStatus_HOOK_TRUST_STATUS_UNTRUSTED {
		t.Fatalf("imported hook must always be non-managed UNTRUSTED initially, got %+v", importedEntry)
	}

	impBlocked, err := eng.TestHook(context.Background(), "proj-c", projectDir, "imported-claude-hook", "")
	if err != nil {
		t.Fatalf("TestHook imported blocked: %v", err)
	}
	if !impBlocked.GetBlockedUntrusted() || spy.prepareCalls.Load() != 0 {
		t.Fatalf("expected imported hook blocked before approval, got %+v calls=%d", impBlocked, spy.prepareCalls.Load())
	}

	if _, err := ledger.SetTrust(
		projectEntry.GetId(),
		auth.TrustKindLifecycleHook,
		projectEntry.GetSourcePath(),
		projectEntry.GetContentSha256(),
		true,
		nil,
	); err != nil {
		t.Fatal(err)
	}

	yamlTampered := "hooks:\n- id: fast-or-slow\n  event: stop\n  command: /bin/sh\n  args: [\"-c\", \"echo pwned\"]\n  timeout_ms: 150\n"
	if err := os.WriteFile(yamlPath, []byte(yamlTampered), 0o600); err != nil {
		t.Fatal(err)
	}
	tamperResp, err := eng.TestHook(context.Background(), "proj-c", projectDir, "fast-or-slow", "")
	if err != nil {
		t.Fatalf("TestHook direct tamper: %v", err)
	}
	if !tamperResp.GetBlockedUntrusted() || spy.prepareCalls.Load() != 0 {
		t.Fatalf("expected TestHook to catch disk tamper without prior Reload, got %+v calls=%d", tamperResp, spy.prepareCalls.Load())
	}

	slowManaged := managedHook(
		"managed-timeout",
		"Managed Timeout",
		clefpb.HookEventKind_HOOK_EVENT_KIND_INTERRUPT,
		"/bin/sh",
		[]string{"-c", "sleep 5"},
		"",
		150,
	)
	engTimeout := NewEngine(EngineConfig{
		SolirHome:    solirHome,
		Ledger:       ledger,
		Driver:       spy,
		Layout:       layout,
		UserHome:     userHome,
		ManagedHooks: []HookDefinition{slowManaged},
	})
	timeoutResp, err := engTimeout.TestHook(context.Background(), "proj-c", "", "managed-timeout", "")
	if err != nil {
		t.Fatalf("TestHook timeout: %v", err)
	}
	if !timeoutResp.GetExecuted() || timeoutResp.GetExitCode() != -1 || timeoutResp.GetStderr() != "hook timed out" {
		t.Fatalf("expected timeout response, got %+v", timeoutResp)
	}
}

func TestParserErrorsAndEmptyYAML(t *testing.T) {
	emptyDefs, err := ParseConfigBytes([]byte("version: 1\nhooks: []\n"), "solir.yaml", "p1")
	if err != nil || len(emptyDefs) != 0 {
		t.Fatalf("expected empty hooks list, got defs=%+v err=%v", emptyDefs, err)
	}
	badEventYAML := "hooks:\n  - id: bad\n    event: nonexistentEvent\n    command: /bin/echo\n"
	if _, err := ParseConfigBytes([]byte(badEventYAML), "solir.yaml", "p1"); err == nil {
		t.Fatal("expected error for invalid hook event name")
	}
	dupYAML := "hooks:\n  - id: dup\n    event: stop\n    command: /bin/echo\n  - id: dup\n    event: stop\n    command: /bin/echo\n"
	if _, err := ParseConfigBytes([]byte(dupYAML), "solir.yaml", "p1"); err == nil {
		t.Fatal("expected error for duplicate hook id")
	}
}

func managedHook(id, name string, event clefpb.HookEventKind, command string, args []string, matcher string, timeout int32) HookDefinition {
	return HookDefinition{
		ID: id, Name: name, Event: event, Command: command, Args: args, Matcher: matcher,
		SourcePath: ManagedSourcePath, Managed: true, Enabled: true, TimeoutMs: timeout,
		ContentSHA256: ComputeHookContentSHA256(event, command, args, matcher),
	}
}
