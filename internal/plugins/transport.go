package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/SkyMythos-ai/skybot/internal/httpbody"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"io"
	"net/http"
	"strings"
	"time"
)

const messageResponseLimit = 4 << 20

const messagingRequestLimit = 20 * time.Second

type imTransport struct {
	transport *http.Transport
}

func (t imTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme != "https" || req.URL.User != nil {
		return nil, errors.New("messaging service requires HTTPS and a URL without credentials")
	}
	return t.transport.RoundTrip(req)
}

func NewIMClient() *http.Client {
	return &http.Client{
		Transport:     imTransport{transport: &http.Transport{DialContext: sandbox.DialPublicTCP}},
		Timeout:       messagingRequestLimit,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func buildIMRequest(ctx context.Context, base, method, path, token string, body any) (*http.Request, error) {
	if base == "" {
		return nil, errors.New("base URL is not configured")
	}
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json; charset=utf-8")
	}
	if tok := strings.TrimSpace(token); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	return req, nil
}

func DoIMJSON(ctx context.Context, client *http.Client, base, method, path, token string, body any, out any) error {
	req, err := buildIMRequest(ctx, base, method, path, token, body)
	if err != nil {
		return err
	}
	status, rawResp, err := httpbody.Do(client, req, messageResponseLimit)
	if err != nil {
		return err
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		return fmt.Errorf("http %d: %s", status, strings.TrimSpace(string(rawResp)))
	}
	if out == nil || len(rawResp) == 0 {
		return nil
	}
	return json.Unmarshal(rawResp, out)
}
