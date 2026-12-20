package sandbox

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"slices"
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
		ReadHeaderTimeout: 10 * time.Second,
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
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	err := r.server.Shutdown(ctx)
	if idleCloser, ok := r.transport.(interface{ CloseIdleConnections() }); ok {
		idleCloser.CloseIdleConnections()
	}
	r.wg.Wait()
	return err
}

func (r *ToolRelay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	select {
	case r.sem <- struct{}{}:
		defer func() { <-r.sem }()
	default:
		http.Error(w, "relay concurrency limit exceeded", http.StatusTooManyRequests)
		return
	}
	grant, status, msg := r.authenticateRequest(req)
	if status != 0 {
		http.Error(w, msg, status)
		return
	}
	if !grant.allowedMethods[strings.ToUpper(req.Method)] {
		http.Error(w, "method not allowed for relay grant", http.StatusMethodNotAllowed)
		return
	}
	bodyBytes, status, msg := r.readRequestBody(w, req)
	if status != 0 {
		http.Error(w, msg, status)
		return
	}
	secretVal, status, msg := r.resolveGrantSecret(grant)
	if status != 0 {
		http.Error(w, msg, status)
		return
	}
	outReq, err := buildOutboundRelayRequest(req, grant, bodyBytes, secretVal)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	r.forwardAndWriteResponse(w, outReq, secretVal)
}

func (r *ToolRelay) authenticateRequest(req *http.Request) (relayGrant, int, string) {
	grantID := strings.TrimSpace(req.Header.Get(RelayGrantHeader))
	lease := req.Header.Get(RelayLeaseHeader)
	if grantID == "" || lease == "" {
		return relayGrant{}, http.StatusUnauthorized, "missing relay grant or lease"
	}
	r.mu.RLock()
	grant, ok := r.grants[grantID]
	r.mu.RUnlock()
	if !ok {
		return relayGrant{}, http.StatusForbidden, "unknown or revoked relay grant"
	}
	if subtle.ConstantTimeCompare([]byte(lease), []byte(grant.leaseSecret)) != 1 {
		return relayGrant{}, http.StatusUnauthorized, "invalid relay lease"
	}
	if !grant.expiresAt.IsZero() && !r.now().Before(grant.expiresAt) {
		r.RevokeGrant(grantID)
		return relayGrant{}, http.StatusForbidden, "relay grant expired"
	}
	return grant, 0, ""
}

func (r *ToolRelay) readRequestBody(w http.ResponseWriter, req *http.Request) ([]byte, int, string) {
	if req.ContentLength > r.maxRequestBodyBytes {
		return nil, http.StatusRequestEntityTooLarge, "request body exceeds relay limit"
	}
	if req.Body == nil {
		return nil, 0, ""
	}
	limited := http.MaxBytesReader(w, req.Body, r.maxRequestBodyBytes)
	bodyBytes, err := io.ReadAll(limited)
	if err == nil {
		return bodyBytes, 0, ""
	}
	var maxErr *http.MaxBytesError
	if errors.As(err, &maxErr) {
		return nil, http.StatusRequestEntityTooLarge, "request body exceeds relay limit"
	}
	return nil, http.StatusBadRequest, "failed to read request body"
}

func (r *ToolRelay) resolveGrantSecret(grant relayGrant) (string, int, string) {
	if grant.secretKeyRef == "" {
		return "", 0, ""
	}
	if r.resolveSecret == nil {
		return "", http.StatusForbidden, "relay secret resolver unavailable"
	}
	secretVal, ok := r.resolveSecret(grant.secretKeyRef)
	if !ok || secretVal == "" {
		return "", http.StatusForbidden, "relay secret unavailable"
	}
	return secretVal, 0, ""
}

func (r *ToolRelay) forwardAndWriteResponse(w http.ResponseWriter, outReq *http.Request, secretVal string) {
	resp, err := r.transport.RoundTrip(outReq)
	if err != nil || resp == nil {
		msg := "upstream returned empty response"
		if err != nil {
			msg = err.Error()
		}
		http.Error(w, msg, http.StatusBadGateway)
		return
	}
	defer func() { _ = resp.Body.Close() }()
	rawBody, decodedGzip, err := r.readResponseBody(resp)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	scrubbedBody := r.scrubPayload(rawBody, secretVal)
	copySanitizedResponseHeaders(w.Header(), resp.Header, decodedGzip, secretVal, r.scrubBytes)
	w.WriteHeader(resp.StatusCode)
	if _, err := w.Write(scrubbedBody); err != nil {
		slog.Debug("tool relay write response failed", "err", err)
	}
}

func (r *ToolRelay) readResponseBody(resp *http.Response) ([]byte, bool, error) {
	raw, err := io.ReadAll(io.LimitReader(resp.Body, r.maxResponseBodyBytes+1))
	if err != nil {
		return nil, false, fmt.Errorf("read upstream response: %w", err)
	}
	if int64(len(raw)) > r.maxResponseBodyBytes {
		return nil, false, errRelayResponseTooLarge
	}
	encoding := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Encoding")))
	if encoding != "gzip" {
		return raw, false, nil
	}
	decoded, err := decodeBoundedGzip(raw, r.maxResponseBodyBytes)
	if err != nil {
		return nil, false, err
	}
	return decoded, true, nil
}

func decodeBoundedGzip(compressed []byte, maxBytes int64) ([]byte, error) {
	gz, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil, fmt.Errorf("decode gzip upstream response: %w", err)
	}
	defer func() { _ = gz.Close() }()
	limit := min(max(int64(len(compressed))*RelayMaxExpansionRatio, relayMinExpansionFloor), maxBytes)
	decoded, err := io.ReadAll(io.LimitReader(gz, limit+1))
	if err != nil {
		return nil, fmt.Errorf("read gzip upstream response: %w", err)
	}
	if int64(len(decoded)) > maxBytes {
		return nil, errRelayResponseTooLarge
	}
	if int64(len(decoded)) > limit {
		return nil, errRelayExpansionExceeded
	}
	return decoded, nil
}

func (r *ToolRelay) scrubPayload(in []byte, secretVal string) []byte {
	out := in
	if secretVal != "" {
		out = bytes.ReplaceAll(out, []byte(secretVal), []byte("[REDACTED]"))
	}
	if r.scrubBytes != nil {
		out = r.scrubBytes(out)
	}
	return out
}

func buildOutboundRelayRequest(req *http.Request, grant relayGrant, body []byte, secretVal string) (*http.Request, error) {
	targetURL, err := buildRelayTargetURL(grant.targetBaseURL, req.URL)
	if err != nil {
		return nil, err
	}
	var bodyReader io.Reader
	if len(body) > 0 {
		bodyReader = bytes.NewReader(body)
	}
	outReq, err := http.NewRequestWithContext(req.Context(), req.Method, targetURL.String(), bodyReader)
	if err != nil {
		return nil, err
	}
	outReq.ContentLength = int64(len(body))
	copySanitizedRequestHeaders(outReq.Header, req.Header, grant.secretHeaderName)
	if grant.secretKeyRef != "" {
		outReq.Header.Set(grant.secretHeaderName, grant.secretValuePrefix+secretVal)
	}
	return outReq, nil
}

func buildRelayTargetURL(base, incoming *url.URL) (*url.URL, error) {
	if incoming != nil && hasParentPathSegment(incoming.Path) {
		return nil, errRelayInvalidTargetPath
	}
	target := *base
	target.Fragment = ""
	if incoming == nil {
		return &target, nil
	}
	if incoming.Path != "" && incoming.Path != "/" {
		target.Path = strings.TrimRight(base.Path, "/") + "/" + strings.TrimLeft(incoming.Path, "/")
	}
	if target.Path == "" {
		target.Path = "/"
	}
	target.RawPath = ""
	if incoming.RawQuery != "" {
		target.RawQuery = joinRawQuery(base.RawQuery, incoming.RawQuery)
	}
	return &target, nil
}

func joinRawQuery(baseQuery, reqQuery string) string {
	if baseQuery == "" {
		return reqQuery
	}
	return baseQuery + "&" + reqQuery
}

func hasParentPathSegment(p string) bool {
	return slices.Contains(strings.Split(p, "/"), "..")
}

func copySanitizedRequestHeaders(dst, src http.Header, secretHeaderName string) {
	extraHop := parseConnectionHeaderTokens(src.Values("Connection"))
	secretLower := strings.ToLower(strings.TrimSpace(secretHeaderName))
	for k, vals := range src {
		lower := strings.ToLower(k)
		if shouldStripRelayRequestHeader(lower, secretLower, extraHop) {
			continue
		}
		for _, v := range vals {
			dst.Add(k, v)
		}
	}
	dst.Set("Accept-Encoding", "identity")
}

func shouldStripRelayRequestHeader(lower, secretLower string, extraHop map[string]bool) bool {
	if strings.HasPrefix(lower, "x-solir-relay-") {
		return true
	}
	if lower == "authorization" || lower == "host" || lower == "accept-encoding" {
		return true
	}
	if secretLower != "" && lower == secretLower {
		return true
	}
	return relayHopByHopHeaders[lower] || extraHop[lower]
}

func copySanitizedResponseHeaders(dst, src http.Header, decodedGzip bool, secretVal string, scrub func([]byte) []byte) {
	extraHop := parseConnectionHeaderTokens(src.Values("Connection"))
	for k, vals := range src {
		lower := strings.ToLower(k)
		if shouldStripRelayResponseHeader(lower, decodedGzip, extraHop) {
			continue
		}
		for _, v := range vals {
			dst.Add(k, scrubHeaderValue(v, secretVal, scrub))
		}
	}
}

func shouldStripRelayResponseHeader(lower string, decodedGzip bool, extraHop map[string]bool) bool {
	if lower == "content-length" || relayHopByHopHeaders[lower] || extraHop[lower] {
		return true
	}
	return decodedGzip && lower == "content-encoding"
}

func scrubHeaderValue(val, secretVal string, scrub func([]byte) []byte) string {
	out := []byte(val)
	if secretVal != "" {
		out = bytes.ReplaceAll(out, []byte(secretVal), []byte("[REDACTED]"))
	}
	if scrub != nil {
		out = scrub(out)
	}
	return string(out)
}

func parseConnectionHeaderTokens(values []string) map[string]bool {
	out := make(map[string]bool)
	for _, raw := range values {
		for part := range strings.SplitSeq(raw, ",") {
			token := strings.ToLower(strings.TrimSpace(part))
			if token != "" {
				out[token] = true
			}
		}
	}
	return out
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
