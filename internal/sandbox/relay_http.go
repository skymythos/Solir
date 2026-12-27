package sandbox

import (
	"bytes"
	"compress/gzip"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
)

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
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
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
	resp := upstreamResponse(w, r.transport, outReq)
	if resp == nil {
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
