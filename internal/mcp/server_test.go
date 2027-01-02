package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func shortTempUnixSocket(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "solir-mcp-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, "coord.sock")
}

func TestServeUsesUnixSocketAndSupportsConcurrency(t *testing.T) {
	sockPath := shortTempUnixSocket(t)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	defer func() { _ = ln.Close() }()

	// Channel barrier ensures two /tool requests overlap concurrently instead of running sequentially.
	arrived := make(chan struct{}, 2)
	release := make(chan struct{})
	var releaseOnce sync.Once

	mux := http.NewServeMux()
	mux.HandleFunc("GET /tools", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok-secret" ||
			r.Header.Get("X-Solir-Project-Id") != "proj-uds" ||
			r.Header.Get("X-Solir-Session-Id") != "sess-main" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode([]ToolDef{
			{
				Name:        "project_dispatch_thread",
				Description: "dispatch",
				Parameters:  map[string]any{"type": "object"},
				Annotations: ReadOnlyAnnotations(),
			},
			{
				Name:        "project_pty_write_stdin",
				Description: "pty write",
				Parameters:  map[string]any{"type": "object"},
			},
		})
	})
	mux.HandleFunc("POST /tool", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok-secret" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		var req struct {
			ID   string          `json:"id"`
			Name string          `json:"name"`
			In   json.RawMessage `json:"input"`
		}
		if dErr := json.NewDecoder(r.Body).Decode(&req); dErr != nil {
			http.Error(w, dErr.Error(), http.StatusBadRequest)
			return
		}
		arrived <- struct{}{}
		<-release
		_ = json.NewEncoder(w).Encode(TextToolResult("ok:"+req.ID, nil))
	})

	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() {
		shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
	})

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	serverErrCh := make(chan error, 1)
	go func() {
		serverErrCh <- Serve(ctx, Config{
			SocketPath: sockPath,
			Token:      "tok-secret",
			ProjectID:  "proj-uds",
			SessionID:  "sess-main",
		}, inR, outW)
		_ = outW.Close()
	}()

	go func() {
		defer func() { _ = inW.Close() }()
		lines := []string{
			`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`,
			`{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`,
			`{"jsonrpc":"2.0","id":"c1","method":"tools/call","params":{"name":"project_dispatch_thread","arguments":{"prompt":"task 1"}}}`,
			`{"jsonrpc":"2.0","id":"c2","method":"tools/call","params":{"name":"project_dispatch_thread","arguments":{"prompt":"task 2"}}}`,
		}
		for _, l := range lines[:3] {
			_, _ = fmt.Fprintln(inW, l)
		}
		_, _ = fmt.Fprintln(inW, lines[3])

		// Wait for both concurrent tools/call handlers to hit the HTTP server simultaneously.
		<-arrived
		<-arrived
		releaseOnce.Do(func() { close(release) })
	}()

	scanner := bufio.NewScanner(outR)
	responses := make([]rpcResponse, 0, 4)
	for scanner.Scan() {
		var resp rpcResponse
		if uErr := json.Unmarshal(scanner.Bytes(), &resp); uErr != nil {
			t.Fatalf("unmarshal response: %v", uErr)
		}
		responses = append(responses, resp)
	}
	if err := <-serverErrCh; err != nil {
		t.Fatalf("Serve error: %v", err)
	}
	if len(responses) != 4 {
		t.Fatalf("expected 4 JSON-RPC responses, got %d: %+v", len(responses), responses)
	}
	assertToolsListAnnotations(t, responses)
}

func assertToolsListAnnotations(t *testing.T, responses []rpcResponse) {
	t.Helper()
	for _, resp := range responses {
		if string(resp.ID) != "2" {
			continue
		}
		raw, err := json.Marshal(resp.Result)
		if err != nil {
			t.Fatalf("marshal tools/list result: %v", err)
		}
		var list struct {
			Tools []map[string]any `json:"tools"`
		}
		if err := json.Unmarshal(raw, &list); err != nil {
			t.Fatalf("unmarshal tools/list result: %v", err)
		}
		if len(list.Tools) != 2 {
			t.Fatalf("expected 2 tools, got %d", len(list.Tools))
		}
		ann, ok := list.Tools[0]["annotations"].(map[string]any)
		if !ok || ann["readOnlyHint"] != true || ann["destructiveHint"] != false || ann["openWorldHint"] != false {
			t.Fatalf("unexpected annotations on first tool: %#v", list.Tools[0]["annotations"])
		}
		if _, exists := list.Tools[1]["annotations"]; exists {
			t.Fatalf("expected unannotated tool to omit annotations, got %#v", list.Tools[1]["annotations"])
		}
		return
	}
	t.Fatal("missing tools/list response")
}

func TestCoordinatorRequiresBothSocketAndToken(t *testing.T) {
	t.Setenv("SOLIR_COORDINATOR_SOCKET", "")
	t.Setenv("SOLIR_COORDINATOR_TOKEN", "")
	for _, cfg := range []Config{{SocketPath: "/tmp/test.sock"}, {Token: "test"}, {}} {
		if _, err := resolveConfig(cfg); err == nil {
			t.Fatal("accepted incomplete coordinator credentials")
		}
	}
	t.Setenv("SOLIR_COORDINATOR_SOCKET", "/tmp/socket")
	t.Setenv("SOLIR_COORDINATOR_TOKEN", "test")
	cfg, err := resolveConfig(Config{SessionID: "active"})
	if err != nil || cfg.SocketPath != "/tmp/socket" || cfg.SessionID != "active" || cfg.Token != "test" {
		t.Fatal("missing resolved coordinator settings")
	}
}
