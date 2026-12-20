package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestSLRVersionAndHelp(t *testing.T) {
	t.Setenv("SOLIR_HOME", t.TempDir())
	var out bytes.Buffer
	var errOut bytes.Buffer

	if err := runCLI([]string{"version"}, &out, &errOut); err != nil {
		t.Fatalf("version failed: %v", err)
	}
	if !strings.Contains(out.String(), "Solir CLI (slr)") {
		t.Fatalf("unexpected version output: %q", out.String())
	}

	out.Reset()
	if err := runCLI([]string{"help"}, &out, &errOut); err != nil {
		t.Fatalf("help failed: %v", err)
	}
	if !strings.Contains(out.String(), "slr daemon") {
		t.Fatalf("unexpected help output: %q", out.String())
	}
}

func TestParseRunPromptFlags(t *testing.T) {
	parsed, err := parseRunPromptFlags([]string{"--project", "p1", "--tool", "codex", "fix", "tests"})
	if err != nil {
		t.Fatalf("parseRunPromptFlags failed: %v", err)
	}
	if parsed.projectID != "p1" || parsed.toolID != "codex" || parsed.prompt != "fix tests" {
		t.Fatalf("unexpected parsed flags: %+v", parsed)
	}
	if _, err := parseRunPromptFlags([]string{"--project", "p1"}); err == nil {
		t.Fatal("expected error for empty prompt")
	}
}
