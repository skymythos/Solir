package sandbox

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	RelayMaxConcurrentConns   = 16
	RelayMaxRequestBodyBytes  = 4 << 20
	RelayMaxResponseBodyBytes = 16 << 20
	RelayMaxExpansionRatio    = 10

	RelayGrantHeader = "X-Solir-Relay-Grant"
	RelayLeaseHeader = "X-Solir-Relay-Lease"

	defaultRelayGrantTTL   = 10 * time.Minute
	relayMinExpansionFloor = 4096
)

var (
	errRelayResponseTooLarge   = errors.New("upstream response exceeds relay size limit")
	errRelayExpansionExceeded  = errors.New("upstream response exceeds expansion ratio limit")
	errRelayInvalidTargetPath  = errors.New("invalid relay request path")
	defaultRelayAllowedMethods = []string{
		http.MethodGet,
		http.MethodPost,
		http.MethodPut,
		http.MethodPatch,
		http.MethodDelete,
		http.MethodHead,
	}
	relayHopByHopHeaders = map[string]bool{
		"connection":          true,
		"proxy-connection":    true,
		"keep-alive":          true,
		"proxy-authenticate":  true,
		"proxy-authorization": true,
		"te":                  true,
		"trailer":             true,
		"transfer-encoding":   true,
		"upgrade":             true,
	}
)

type SecretResolverFunc func(keyRef string) (string, bool)

type RelayGrantSpec struct {
	SessionID            string
	TargetBaseURL        string
	AllowedMethods       []string
	SecretHeaderName     string
	SecretValuePrefix    string
	SecretKeyRef         string
	TTL                  time.Duration
	AllowLoopbackForTest bool
}

type RelayLease struct {
	GrantID     string
	LeaseHeader string
	LeaseSecret string
	RelayURL    string
	ExpiresAt   time.Time
}

type RelayConfig struct {
	ResolveSecret        SecretResolverFunc
	MaxConcurrentConns   int
	MaxRequestBodyBytes  int64
	MaxResponseBodyBytes int64
	Transport            http.RoundTripper
	ScrubBytes           func([]byte) []byte
}

type relayGrant struct {
	grantID           string
	sessionID         string
	targetBaseURL     *url.URL
	allowedMethods    map[string]bool
	secretHeaderName  string
	secretValuePrefix string
	secretKeyRef      string
	leaseSecret       string
	expiresAt         time.Time
}

type ToolRelay struct {
	resolveSecret        SecretResolverFunc
	maxRequestBodyBytes  int64
	maxResponseBodyBytes int64
	transport            http.RoundTripper
	scrubBytes           func([]byte) []byte
	now                  func() time.Time

	closed bool
	server *http.Server
	port   int
	sem    chan struct{}
	wg     sync.WaitGroup

	mu     sync.RWMutex
	grants map[string]relayGrant
}

func (r *ToolRelay) listenLocked() error {
	if r.closed {
		return errors.New("tool relay is closed")
	}
	if r.port != 0 {
		return nil
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return fmt.Errorf("listen tool relay: %w", err)
	}
	tcpAddr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		if closeErr := ln.Close(); closeErr != nil {
			slog.Debug("close non-tcp relay listener", "err", closeErr)
		}
		return errors.New("tool relay listener did not bind TCP address")
	}
	r.port = tcpAddr.Port
	r.wg.Go(func() {
		if serveErr := r.server.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			slog.Debug("tool relay serve ended", "err", serveErr)
		}
	})
	return nil
}

func NewToolRelay(cfg RelayConfig) *ToolRelay {
	maxConns := cfg.MaxConcurrentConns
	if maxConns <= 0 {
		maxConns = RelayMaxConcurrentConns
	}
	maxReq := cfg.MaxRequestBodyBytes
	if maxReq <= 0 {
		maxReq = RelayMaxRequestBodyBytes
	}
	maxResp := cfg.MaxResponseBodyBytes
	if maxResp <= 0 {
		maxResp = RelayMaxResponseBodyBytes
	}
	transport := cfg.Transport
	if transport == nil {
		transport = &http.Transport{
			DialContext:        dialUpstreamSafe,
			DisableKeepAlives:  true,
			DisableCompression: true,
		}
	}
	r := &ToolRelay{
		resolveSecret:        cfg.ResolveSecret,
		maxRequestBodyBytes:  maxReq,
		maxResponseBodyBytes: maxResp,
		transport:            transport,
		scrubBytes:           cfg.ScrubBytes,
		now:                  time.Now,
		sem:                  make(chan struct{}, maxConns),
		grants:               make(map[string]relayGrant),
	}
	r.server = &http.Server{
		Handler:           r,
		ReadHeaderTimeout: headerReadLimit,
	}
	return r
}

func (r *ToolRelay) URL() string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.closed || r.port == 0 {
		return ""
	}
	return relayURL(r.port)
}

func relayURL(port int) string {
	return fmt.Sprintf("http://127.0.0.1:%d", port)
}

func (r *ToolRelay) Endpoint() string {
	return r.URL()
}

func (r *ToolRelay) IssueGrant(spec RelayGrantSpec) (RelayLease, error) {
	baseURL, err := parseRelayBaseURL(spec.TargetBaseURL, spec.AllowLoopbackForTest)
	if err != nil {
		return RelayLease{}, err
	}
	methods, err := normalizeRelayMethods(spec.AllowedMethods)
	if err != nil {
		return RelayLease{}, err
	}
	headerName, err := normalizeRelaySecretHeader(spec.SecretHeaderName, spec.SecretKeyRef)
	if err != nil {
		return RelayLease{}, err
	}
	grantID, err := randomRelayHex(16)
	if err != nil {
		return RelayLease{}, fmt.Errorf("generate grant id: %w", err)
	}
	leaseSecret, err := randomRelayHex(32)
	if err != nil {
		return RelayLease{}, fmt.Errorf("generate lease secret: %w", err)
	}
	ttl := spec.TTL
	if ttl <= 0 {
		ttl = defaultRelayGrantTTL
	}
	expiresAt := r.now().UTC().Add(ttl)
	grant := relayGrant{
		grantID:           grantID,
		sessionID:         strings.TrimSpace(spec.SessionID),
		targetBaseURL:     baseURL,
		allowedMethods:    methods,
		secretHeaderName:  headerName,
		secretValuePrefix: spec.SecretValuePrefix,
		secretKeyRef:      strings.TrimSpace(spec.SecretKeyRef),
		leaseSecret:       leaseSecret,
		expiresAt:         expiresAt,
	}
	r.mu.Lock()
	if err := r.listenLocked(); err != nil {
		r.mu.Unlock()
		return RelayLease{}, err
	}
	r.grants[grantID] = grant
	port := r.port
	r.mu.Unlock()
	return RelayLease{
		GrantID:     grantID,
		LeaseHeader: RelayLeaseHeader,
		LeaseSecret: leaseSecret,
		RelayURL:    relayURL(port),
		ExpiresAt:   expiresAt,
	}, nil
}

func (r *ToolRelay) RevokeGrant(grantID string) {
	id := strings.TrimSpace(grantID)
	if id == "" {
		return
	}
	r.mu.Lock()
	delete(r.grants, id)
	r.mu.Unlock()
}

func (r *ToolRelay) RevokeSession(sessionID string) int {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return 0
	}
	revoked := 0
	r.mu.Lock()
	for id, g := range r.grants {
		if g.sessionID == sid {
			delete(r.grants, id)
			revoked++
		}
	}
	r.mu.Unlock()
	return revoked
}

func (r *ToolRelay) HasSessionGrants(sessionID string) bool {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, g := range r.grants {
		if g.sessionID == sid {
			return true
		}
	}
	return false
}

func (r *ToolRelay) ActiveLeaseSecrets() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]string, 0, len(r.grants))
	for _, g := range r.grants {
		if g.leaseSecret != "" {
			out = append(out, g.leaseSecret)
		}
	}
	return out
}

func (r *ToolRelay) Close() error {
	r.mu.Lock()
	r.closed = true
	clear(r.grants)
	r.mu.Unlock()
	ctx, cancel := shutdownBudget.bind(context.Background())
	defer cancel()
	err := r.server.Shutdown(ctx)
	if idleCloser, ok := r.transport.(interface{ CloseIdleConnections() }); ok {
		idleCloser.CloseIdleConnections()
	}
	r.wg.Wait()
	return err
}

func parseRelayBaseURL(raw string, allowLoopbackForTest bool) (*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if !allowLoopbackForTest {
		if err := ValidatePublicURL(trimmed); err != nil {
			return nil, err
		}
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("invalid target base url: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, errors.New("target base url must use http or https scheme")
	}
	if u.User != nil {
		return nil, errors.New("target base url must not embed credentials")
	}
	if strings.TrimSpace(u.Hostname()) == "" {
		return nil, errors.New("target base url host is required")
	}
	return u, nil
}

func normalizeRelayMethods(raw []string) (map[string]bool, error) {
	source := raw
	if len(source) == 0 {
		source = defaultRelayAllowedMethods
	}
	out := make(map[string]bool, len(source))
	for _, m := range source {
		upper := strings.ToUpper(strings.TrimSpace(m))
		if upper == "" {
			continue
		}
		if upper == http.MethodConnect || upper == http.MethodTrace {
			return nil, fmt.Errorf("forbidden relay http method: %s", upper)
		}
		out[upper] = true
	}
	if len(out) == 0 {
		return nil, errors.New("at least one allowed http method is required")
	}
	return out, nil
}

func normalizeRelaySecretHeader(headerName, keyRef string) (string, error) {
	trimmedHeader := strings.TrimSpace(headerName)
	trimmedRef := strings.TrimSpace(keyRef)
	if trimmedHeader == "" && trimmedRef != "" {
		trimmedHeader = "Authorization"
	}
	if strings.ContainsAny(trimmedHeader, "\r\n\x00: ") {
		return "", errors.New("invalid secret header name")
	}
	return trimmedHeader, nil
}

func randomRelayHex(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}
