package sandbox

import (
	"bytes"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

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
