package plugins

import (
	"net/http"
	"testing"
)

func TestIMTransportOnlyDialsPublicTLS(t *testing.T) {
	for _, raw := range []string{"http://example.com", "https://127.0.0.1", "https://[::1]", "https://user@example.com"} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, raw, nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp, err := NewIMClient().Do(req); err == nil {
			defer func() { _ = resp.Body.Close() }()
			t.Fatalf("accepted non-public URL %s", raw)
		}
	}
}
