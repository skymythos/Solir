package sandbox

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func newTestRelayHTTPClient() (*http.Client, func()) {
	tr := &http.Transport{DisableKeepAlives: true}
	return &http.Client{
		Transport: tr,
		Timeout:   5 * time.Second,
	}, tr.CloseIdleConnections
}

func TestToolRelaySecretInjectionHeaderStrippingAndResponseScrubbing(t *testing.T) {
	const realSecret = "sk-live-upstream-secret-99999"
	const extraSecret = "ghp_extra_scrubbed_token_12345"

	var gotAuth string
	var gotGrantHeader string
	var gotLeaseHeader string
	var gotPath string
	var gotQuery string
	var gotBody string

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotGrantHeader = r.Header.Get(RelayGrantHeader)
		gotLeaseHeader = r.Header.Get(RelayLeaseHeader)
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		raw, _ := io.ReadAll(r.Body)
		gotBody = string(raw)
		w.Header().Set("X-Echoed-Token", "leak="+realSecret)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"echo":"` + realSecret + `","extra":"` + extraSecret + `"}`))
	}))
	defer upstream.Close()

	relay, err := StartToolRelay(RelayConfig{
		ResolveSecret: func(keyRef string) (string, bool) {
			if keyRef == "openai_prod" {
				return realSecret, true
			}
			return "", false
		},
		ScrubBytes: func(in []byte) []byte {
			return bytes.ReplaceAll(in, []byte(extraSecret), []byte("[SCRUBBED]"))
		},
	})
	if err != nil {
		t.Fatalf("StartToolRelay: %v", err)
	}
	defer func() { _ = relay.Close() }()

	lease, err := relay.IssueGrant(RelayGrantSpec{
		SessionID:            "sess-1",
		TargetBaseURL:        upstream.URL + "/v1",
		AllowedMethods:       []string{http.MethodPost},
		SecretHeaderName:     "Authorization",
		SecretValuePrefix:    "Bearer ",
		SecretKeyRef:         "openai_prod",
		TTL:                  time.Minute,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatalf("IssueGrant: %v", err)
	}
	if lease.GrantID == "" || lease.LeaseSecret == "" || lease.LeaseHeader != RelayLeaseHeader {
		t.Fatalf("unexpected lease: %+v", lease)
	}
	if strings.Contains(lease.LeaseSecret, realSecret) || len(lease.LeaseSecret) != 64 {
		t.Fatalf("lease secret must be ephemeral 32-byte hex token, got len=%d", len(lease.LeaseSecret))
	}

	client, cleanup := newTestRelayHTTPClient()
	defer cleanup()

	req, err := http.NewRequest(http.MethodPost, lease.RelayURL+"/responses?mode=fast", strings.NewReader(`{"prompt":"hi"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set(RelayGrantHeader, lease.GrantID)
	req.Header.Set(lease.LeaseHeader, lease.LeaseSecret)
	req.Header.Set("Authorization", "Bearer spoofed-caller-token")
	req.Header.Set("X-Solir-Relay-Extra", "must-be-stripped")

	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("relay request: %v", err)
	}
	respBody, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d (%s)", resp.StatusCode, string(respBody))
	}
	if gotAuth != "Bearer "+realSecret {
		t.Fatalf("expected upstream Authorization %q, got %q", "Bearer "+realSecret, gotAuth)
	}
	if gotGrantHeader != "" || gotLeaseHeader != "" {
		t.Fatalf("relay headers leaked upstream: grant=%q lease=%q", gotGrantHeader, gotLeaseHeader)
	}
	if gotPath != "/v1/responses" || gotQuery != "mode=fast" || gotBody != `{"prompt":"hi"}` {
		t.Fatalf("unexpected upstream request: path=%q query=%q body=%q", gotPath, gotQuery, gotBody)
	}
	if strings.Contains(string(respBody), realSecret) || strings.Contains(string(respBody), extraSecret) {
		t.Fatalf("secret leaked in relay response body: %s", string(respBody))
	}
	if !strings.Contains(string(respBody), "[REDACTED]") || !strings.Contains(string(respBody), "[SCRUBBED]") {
		t.Fatalf("expected redacted placeholders in response body: %s", string(respBody))
	}
	if strings.Contains(resp.Header.Get("X-Echoed-Token"), realSecret) {
		t.Fatalf("secret leaked in response header: %q", resp.Header.Get("X-Echoed-Token"))
	}
}

func TestToolRelayAuthExpiryRevocationAndMethodEnforcement(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	defer upstream.Close()

	relay, err := StartToolRelay(RelayConfig{
		ResolveSecret: func(string) (string, bool) {
			return "secret-val", true
		},
	})
	if err != nil {
		t.Fatalf("StartToolRelay: %v", err)
	}
	defer func() { _ = relay.Close() }()

	baseNow := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	var clockMu sync.Mutex
	curNow := baseNow
	relay.now = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return curNow
	}

	leaseA, err := relay.IssueGrant(RelayGrantSpec{
		SessionID:            "sess-a",
		TargetBaseURL:        upstream.URL,
		AllowedMethods:       []string{http.MethodGet},
		SecretKeyRef:         "k1",
		TTL:                  30 * time.Second,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	leaseB, err := relay.IssueGrant(RelayGrantSpec{
		SessionID:            "sess-b",
		TargetBaseURL:        upstream.URL,
		AllowedMethods:       []string{http.MethodGet},
		SecretKeyRef:         "k1",
		TTL:                  5 * time.Minute,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	client, cleanup := newTestRelayHTTPClient()
	defer cleanup()

	doCall := func(method, grantID, leaseSecret string) int {
		t.Helper()
		req, reqErr := http.NewRequest(method, relay.URL()+"/ping", nil)
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		if grantID != "" {
			req.Header.Set(RelayGrantHeader, grantID)
		}
		if leaseSecret != "" {
			req.Header.Set(RelayLeaseHeader, leaseSecret)
		}
		resp, doErr := client.Do(req)
		if doErr != nil {
			t.Fatalf("client.Do: %v", doErr)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		return resp.StatusCode
	}

	if status := doCall(http.MethodGet, "", ""); status != http.StatusUnauthorized {
		t.Fatalf("missing credentials expected 401, got %d", status)
	}
	if status := doCall(http.MethodGet, leaseA.GrantID, strings.Repeat("0", 64)); status != http.StatusUnauthorized {
		t.Fatalf("wrong lease expected 401, got %d", status)
	}
	if status := doCall(http.MethodPost, leaseA.GrantID, leaseA.LeaseSecret); status != http.StatusMethodNotAllowed {
		t.Fatalf("disallowed method expected 405, got %d", status)
	}
	if status := doCall(http.MethodGet, leaseA.GrantID, leaseA.LeaseSecret); status != http.StatusOK {
		t.Fatalf("valid grant expected 200, got %d", status)
	}

	clockMu.Lock()
	curNow = baseNow.Add(31 * time.Second)
	clockMu.Unlock()
	if status := doCall(http.MethodGet, leaseA.GrantID, leaseA.LeaseSecret); status != http.StatusForbidden {
		t.Fatalf("expired lease expected 403, got %d", status)
	}
	if status := doCall(http.MethodGet, leaseB.GrantID, leaseB.LeaseSecret); status != http.StatusOK {
		t.Fatalf("unexpired leaseB expected 200, got %d", status)
	}

	relay.RevokeSession("sess-b")
	if status := doCall(http.MethodGet, leaseB.GrantID, leaseB.LeaseSecret); status != http.StatusForbidden {
		t.Fatalf("revoked session lease expected 403, got %d", status)
	}

	leaseC, err := relay.IssueGrant(RelayGrantSpec{
		SessionID:            "sess-c",
		TargetBaseURL:        upstream.URL,
		AllowedMethods:       []string{http.MethodGet},
		SecretKeyRef:         "k1",
		TTL:                  time.Minute,
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	relay.RevokeGrant(leaseC.GrantID)
	if status := doCall(http.MethodGet, leaseC.GrantID, leaseC.LeaseSecret); status != http.StatusForbidden {
		t.Fatalf("revoked grant expected 403, got %d", status)
	}
}

func TestToolRelayBodySizeLimitAndGzipExpansionGuard(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/gzip-bomb":
			var compressed bytes.Buffer
			gz := gzip.NewWriter(&compressed)
			_, _ = gz.Write(bytes.Repeat([]byte("A"), 200000))
			_ = gz.Close()
			w.Header().Set("Content-Encoding", "gzip")
			_, _ = w.Write(compressed.Bytes())
		case "/big-resp":
			_, _ = w.Write(bytes.Repeat([]byte("B"), 2048))
		default:
			_, _ = w.Write([]byte("ok"))
		}
	}))
	defer upstream.Close()

	relay, err := StartToolRelay(RelayConfig{
		MaxRequestBodyBytes:  64,
		MaxResponseBodyBytes: 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = relay.Close() }()

	lease, err := relay.IssueGrant(RelayGrantSpec{
		SessionID:            "sess-limits",
		TargetBaseURL:        upstream.URL,
		AllowedMethods:       []string{http.MethodGet, http.MethodPost},
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	client, cleanup := newTestRelayHTTPClient()
	defer cleanup()

	reqOversized, err := http.NewRequest(http.MethodPost, lease.RelayURL+"/upload", bytes.NewReader(bytes.Repeat([]byte("x"), 128)))
	if err != nil {
		t.Fatal(err)
	}
	reqOversized.Header.Set(RelayGrantHeader, lease.GrantID)
	reqOversized.Header.Set(RelayLeaseHeader, lease.LeaseSecret)
	resp, err := client.Do(reqOversized)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized body, got %d", resp.StatusCode)
	}

	pr, pw := io.Pipe()
	go func() {
		_, _ = pw.Write(bytes.Repeat([]byte("y"), 128))
		_ = pw.Close()
	}()
	reqChunked, err := http.NewRequest(http.MethodPost, lease.RelayURL+"/upload", pr)
	if err != nil {
		t.Fatal(err)
	}
	reqChunked.ContentLength = -1
	reqChunked.Header.Set(RelayGrantHeader, lease.GrantID)
	reqChunked.Header.Set(RelayLeaseHeader, lease.LeaseSecret)
	respChunked, err := client.Do(reqChunked)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, respChunked.Body)
	_ = respChunked.Body.Close()
	if respChunked.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized chunked body, got %d", respChunked.StatusCode)
	}

	for _, path := range []string{"/big-resp", "/gzip-bomb"} {
		req, reqErr := http.NewRequest(http.MethodGet, lease.RelayURL+path, nil)
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		req.Header.Set(RelayGrantHeader, lease.GrantID)
		req.Header.Set(RelayLeaseHeader, lease.LeaseSecret)
		rResp, doErr := client.Do(req)
		if doErr != nil {
			t.Fatalf("%s request failed: %v", path, doErr)
		}
		_, _ = io.Copy(io.Discard, rResp.Body)
		_ = rResp.Body.Close()
		if rResp.StatusCode != http.StatusBadGateway {
			t.Fatalf("expected 502 for %s, got %d", path, rResp.StatusCode)
		}
	}
}

func TestToolRelayRejectsSSRFTargetsWhenLoopbackDisabled(t *testing.T) {
	relay, err := StartToolRelay(RelayConfig{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = relay.Close() }()

	blocked := []string{
		"http://127.0.0.1:8080/v1",
		"http://localhost:8080/v1",
		"http://[::1]:8080/v1",
		"http://10.0.0.1/v1",
		"http://172.16.0.1/v1",
		"http://192.168.1.1/v1",
		"http://169.254.169.254/latest/meta-data",
		"http://metadata.google.internal/v1",
		"https://user:pass@api.example.com/v1",
	}
	for _, target := range blocked {
		if _, grantErr := relay.IssueGrant(RelayGrantSpec{
			TargetBaseURL:        target,
			AllowLoopbackForTest: false,
		}); grantErr == nil {
			t.Fatalf("expected SSRF target %q to be rejected", target)
		}
	}

	if _, grantErr := relay.IssueGrant(RelayGrantSpec{
		TargetBaseURL:        "https://api.example.com/v1",
		AllowLoopbackForTest: false,
	}); grantErr != nil {
		t.Fatalf("expected public target to be accepted, got %v", grantErr)
	}
}

func TestToolRelayConcurrencyCapReturns429(t *testing.T) {
	entered := make(chan struct{}, 2)
	release := make(chan struct{})

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		entered <- struct{}{}
		<-release
		_, _ = w.Write([]byte("done"))
	}))
	defer upstream.Close()

	relay, err := StartToolRelay(RelayConfig{
		MaxConcurrentConns: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = relay.Close() }()

	lease, err := relay.IssueGrant(RelayGrantSpec{
		SessionID:            "sess-cap",
		TargetBaseURL:        upstream.URL,
		AllowedMethods:       []string{http.MethodGet},
		AllowLoopbackForTest: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	client, cleanup := newTestRelayHTTPClient()
	defer cleanup()

	firstStatusCh := make(chan int, 1)
	go func() {
		req, reqErr := http.NewRequest(http.MethodGet, lease.RelayURL+"/slow", nil)
		if reqErr != nil {
			firstStatusCh <- 0
			return
		}
		req.Header.Set(RelayGrantHeader, lease.GrantID)
		req.Header.Set(RelayLeaseHeader, lease.LeaseSecret)
		resp, doErr := client.Do(req)
		if doErr != nil {
			firstStatusCh <- 0
			return
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		firstStatusCh <- resp.StatusCode
	}()

	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		close(release)
		t.Fatal("timed out waiting for first relay request to reach upstream")
	}

	reqSecond, err := http.NewRequest(http.MethodGet, lease.RelayURL+"/overflow", nil)
	if err != nil {
		close(release)
		t.Fatal(err)
	}
	reqSecond.Header.Set(RelayGrantHeader, lease.GrantID)
	reqSecond.Header.Set(RelayLeaseHeader, lease.LeaseSecret)
	respSecond, err := client.Do(reqSecond)
	if err != nil {
		close(release)
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, respSecond.Body)
	_ = respSecond.Body.Close()

	close(release)
	firstStatus := <-firstStatusCh

	if respSecond.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 when concurrency cap exceeded, got %d", respSecond.StatusCode)
	}
	if firstStatus != http.StatusOK {
		t.Fatalf("expected first request to succeed with 200, got %d", firstStatus)
	}
}
