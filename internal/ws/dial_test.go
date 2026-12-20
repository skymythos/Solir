package ws

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/coder/websocket"
)

func TestDialRejectsRedirectsAndPreservesHTTPStatus(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, "/unauthorized", http.StatusTemporaryRedirect)
			return
		}
		http.Error(w, "unauthorized", http.StatusUnauthorized)
	}))
	defer server.Close()
	for path, want := range map[string]int{"/redirect": http.StatusTemporaryRedirect, "/unauthorized": http.StatusUnauthorized} {
		conn, status, err := Dial(t.Context(), "ws"+strings.TrimPrefix(server.URL, "http")+path, nil, nil)
		if err == nil || conn != nil || status != want {
			t.Fatalf("%s: status=%d, error=%v", path, status, err)
		}
	}
}

func TestDialBoundsMessageSizes(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Errorf("accept: %v", err)
			return
		}
		defer func() { _ = conn.CloseNow() }()
		payload := make([]byte, maxMessageSize+1)
		if err := conn.Write(r.Context(), websocket.MessageBinary, payload[:maxMessageSize]); err != nil {
			t.Errorf("write: %v", err)
			return
		}
		if err := conn.Write(r.Context(), websocket.MessageBinary, payload); err != nil {
			return
		}
		_, _, err = conn.Read(r.Context())
		if err == nil {
			t.Error("expected connection to close on oversized message")
		}
	}))
	defer server.Close()
	conn, _, err := Dial(t.Context(), "ws"+strings.TrimPrefix(server.URL, "http"), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.CloseNow() }()
	_, data, err := conn.Read(t.Context())
	if err != nil || len(data) != maxMessageSize {
		t.Fatalf("limit: received %d bytes, error=%v", len(data), err)
	}
	if _, _, err := conn.Read(t.Context()); !errors.Is(err, websocket.ErrMessageTooBig) {
		t.Fatalf("oversized message: %v", err)
	}
}
