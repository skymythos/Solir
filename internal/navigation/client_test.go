package navigation

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func writeTestFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestRegisteredServerRoundTrip(t *testing.T) {
	tests := []struct {
		env, path, source     string
		line, col, definition uint32
	}{
		{"SOLIR_TEST_GOPLS", "example.go", "package example\nfunc answer() int { return 42 }\nfunc value() int { return answer() }\n", 2, 28, 1},
		{"SOLIR_TEST_CLANGD", "example.c", "int answer(void) { return 42; }\nint value(void) { return answer(); }\n", 1, 26, 0},
		{"SOLIR_TEST_CLANGD", "example.cpp", "int answer() { return 42; }\nint value() { return answer(); }\n", 1, 23, 0},
		{"SOLIR_TEST_SOURCEKIT", "entry.swift", "func answer() -> Int { return 42 }\nfunc value() -> Int { return answer() }\n", 1, 31, 0},
		{"SOLIR_TEST_TSLS", "example.js", "function answer() { return 42; }\nexport function value() { return answer(); }\n", 1, 35, 0},
		{"SOLIR_TEST_TSLS", "example.ts", "function answer() { return 42; }\nexport function value() { return answer(); }\n", 1, 35, 0},
	}
	for _, tc := range tests {
		if os.Getenv(tc.env) == "" {
			continue
		}
		t.Run(tc.path, func(t *testing.T) {
			home, err := os.UserHomeDir()
			if err != nil {
				t.Fatal(err)
			}
			server, err := Register(Language(tc.path), os.Getenv(tc.env), home)
			if err != nil {
				t.Fatal(err)
			}
			pool := NewPool(t.Context(), sandbox.NewDefaultDriver(), home)
			defer pool.Stop("")
			root := filepath.Join(t.TempDir(), "local project")
			if err := os.Mkdir(root, 0700); err != nil {
				t.Fatal(err)
			}
			writeTestFile(t, filepath.Join(root, "go.mod"), "module local.test/example\n\ngo 1.23\n")
			writeTestFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noEmit":true,"allowJs":true}}`)
			writeTestFile(t, filepath.Join(root, tc.path), tc.source)
			ctx, cancel := context.WithTimeout(t.Context(), 36*time.Second)
			defer cancel()
			q := Request{Action: "definition", Root: root, Path: tc.path, Content: tc.source, Position: Position{Line: tc.line, Character: tc.col}}
			start := time.Now()
			result, err := pool.Run(ctx, server, q)
			t.Logf("definition in %s: %+v", time.Since(start), result)
			if err != nil || len(result.Locations) != 1 || result.Locations[0].Start.Line != tc.definition {
				t.Fatalf("definition failed: %v", err)
			}
			assertWorkerStatus(t, pool, server, q)
			q.Action = "references"
			start = time.Now()
			refs, err := pool.Run(ctx, server, q)
			t.Logf("references in %s: %+v", time.Since(start), refs)
			if err != nil || len(refs.Locations) < 2 {
				t.Fatalf("references failed: %v", err)
			}
			pool.Stop(server.Key)
			if pool.Active(server.Key) {
				t.Fatal("worker still active")
			}
		})
	}
}

func TestLocationBoundariesAndColumns(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "source file.go")
	writeTestFile(t, path, "package p")
	if err := os.Symlink(path, filepath.Join(dir, "other.go")); err != nil {
		t.Fatal(err)
	}
	selection := Range{Start: Position{Character: 2}, End: Position{Character: 6}}
	locations := []rawLocation{{URI: fileURI(path), Range: &selection}, {TargetURI: fileURI(path), TargetSelectionRange: &selection},
		{URI: "https://example.org/file", Range: &selection}, {URI: fileURI(filepath.Join(dir, "other.go")), Range: &selection},
		{URI: "file://server.example/a", Range: &selection}, {URI: fileURI(filepath.Join(dir, "..", "escape")), Range: &selection}}
	raw, err := json.Marshal(locations)
	if err != nil {
		t.Fatal(err)
	}
	parsed, incomplete, err := decodeLocations(raw, dir)
	if err != nil || !incomplete || len(parsed) != 1 || parsed[0].Path != "source file.go" {
		t.Fatalf("bad locations: %+v %v", parsed, err)
	}
	line := "\U0001f4c1read()"
	if _, ok := Offset(line, 1); ok {
		t.Fatal("accepted half a surrogate")
	}
	if snippet, ok := Preview(line, parsed[0]); !ok || snippet.Text != line || snippet.Usage != "call" || snippet.Start != 0 {
		t.Fatalf("%+v", snippet)
	}
	shifted := Location{Range: Range{Start: Position{Character: 4}, End: Position{Character: 8}}}
	if snippet, ok := Preview("  "+line, shifted); !ok || snippet.Start != 2 || snippet.Text != line {
		t.Fatalf("unexpected preview: %+v", snippet)
	}
}

func TestRPCChecksSizesAndDeclinesWrites(t *testing.T) {
	for _, body := range []string{"Content-Length: 1024000000\r\n\r\n", "Header\r\n\r\n", "Content-Length: 2\r\nContent-Length: 3\r\n\r\n{}"} {
		if _, err := readMessage(bufio.NewReader(strings.NewReader(body))); !errors.Is(err, ErrProtocol) {
			t.Fatal(err)
		}
	}
	tr := &transport{}
	for _, name := range []string{"workspace/applyEdit", "workspace/executeCommand", "window/showDocument"} {
		if tr.respond(message{Method: name})["error"] == nil {
			t.Fatal(name)
		}
	}
}

func assertWorkerStatus(t *testing.T, pool *Pool, server Server, q Request) {
	t.Helper()
	root, err := filepath.EvalSymlinks(q.Root)
	if err != nil {
		t.Fatal(err)
	}
	status, active := pool.Status(q.Project, root, server.Key)
	if !active || len(status.Capabilities) == 0 || len(status.Locations) != 0 {
		t.Fatalf("wrong worker status: %+v", status)
	}
	if _, other := pool.Status(q.Project, root+"-other", server.Key); other {
		t.Fatal("another copy inherited the worker")
	}
}

func TestCancelledNavigationLeavesNoServer(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "sample.go"), "package example")
	pool := NewPool(t.Context(), nil, root)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	server := Server{Language: "go", Key: "never-started"}
	_, err := pool.Run(ctx, server, Request{Action: "definition", Root: root, Path: "sample.go"})
	if !errors.Is(err, context.Canceled) || pool.Active(server.Key) {
		t.Fatalf("unexpected cancelled job: %v", err)
	}
}

func TestRegisteredServerOmitsLaunchers(t *testing.T) {
	home := t.TempDir()
	bin := filepath.Join(home, "bin")
	shims := filepath.Join(home, ".cargo", "bin")
	toolchain := filepath.Join(home, ".rustup", "toolchains", "installed", "bin")
	for _, dir := range []string{bin, shims, toolchain} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin)
	launcher := filepath.Join(bin, "rustup")
	path := filepath.Join(toolchain, "rust-analyzer")
	for _, file := range []string{launcher, path} {
		if err := os.WriteFile(file, []byte("test"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	alias := filepath.Join(shims, "rust-analyzer")
	proxy := filepath.Join(bin, "rust-analyzer")
	if err := os.Symlink(launcher, alias); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(launcher, proxy); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{alias, proxy} {
		if _, err := Register("rust", p, home); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("allowed proxy %s: %v", p, err)
		}
	}
	found := false
	for _, candidate := range Candidates("rust", home) {
		if candidate.Path == alias || candidate.Path == proxy || candidate.Key != "" {
			t.Fatalf("invalid candidate %+v", candidate)
		}
		found = found || candidate.Path == path
	}
	if !found {
		t.Fatal("missed installed toolchain")
	}
}

func TestLocationBoundariesForDocumentHighlights(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "entry.swift")
	writeTestFile(t, path, "item = 42")
	uri := fileURI(path)
	data := json.RawMessage(`[
		{"uri":"file:///other.swift","kind":3,"range":{"start":{},"end":{"character":4}}},
		{"kind":1,"range":{"start":{},"end":{"character":4}}},
		{"range":null}
	]`)
	out, err := decodeHighlights(data, dir, uri)
	if err != nil || len(out) != 1 || out[0].Path != "entry.swift" || out[0].Usage != "write" {
		t.Fatalf("unexpected document highlights: %+v %v", out, err)
	}
	if _, err := decodeHighlights(json.RawMessage("{}"), dir, uri); !errors.Is(err, ErrProtocol) {
		t.Fatalf("unexpected highlights error: %v", err)
	}
	if classifyUsage("func (r *report) ", "(items []item)") != "declaration" {
		t.Fatal("method declaration identified as a call")
	}
}
