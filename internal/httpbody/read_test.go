package httpbody

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestResponseLimitAndStatus(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte("body"))
	}))
	defer srv.Close()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	status, body, err := Do(srv.Client(), req, 4)
	if err != nil || status != http.StatusForbidden || string(body) != "body" {
		t.Fatalf("exact response: %v %q %v", status, body, err)
	}
	status, body, err = Do(srv.Client(), req, 3)
	if err == nil || status != http.StatusForbidden || body != nil {
		t.Fatalf("truncated response: %v %q %v", status, body, err)
	}
}
