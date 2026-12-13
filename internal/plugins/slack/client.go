package slack

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	PluginID            = "solir.slack"
	KeychainRefBotToken = "solir.plugin.slack.bot_token"
	KeychainRefAppToken = "solir.plugin.slack.app_token"
	DefaultAPIBase      = "https://slack.com/api"
)

type AuthTestResult struct {
	Team   string `json:"team"`
	User   string `json:"user"`
	UserID string `json:"user_id"`
	BotID  string `json:"bot_id"`
}

type ChannelSummary struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	IsPrivate  bool   `json:"is_private"`
	IsMember   bool   `json:"is_member"`
	NumMembers int    `json:"num_members"`
}

type HistoryMessage struct {
	TS       string `json:"ts"`
	ThreadTS string `json:"thread_ts,omitempty"`
	User     string `json:"user,omitempty"`
	BotID    string `json:"bot_id,omitempty"`
	Text     string `json:"text"`
}

type Client struct {
	HTTPClient *http.Client
	mu         sync.RWMutex
	BaseURL    string
}

func NewClient(baseURL string) *Client {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		base = DefaultAPIBase
	}
	return &Client{
		BaseURL: base,
		HTTPClient: &http.Client{
			Timeout:       20 * time.Second,
			Transport:     &http.Transport{Proxy: http.ProxyFromEnvironment},
			CheckRedirect: sameOriginRedirectGuard,
		},
	}
}

func (c *Client) SetBaseURL(baseURL string) {
	c.mu.Lock()
	c.BaseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if c.BaseURL == "" {
		c.BaseURL = DefaultAPIBase
	}
	c.mu.Unlock()
}

func (c *Client) baseURLSnapshot() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.BaseURL
}

func ValidateBaseURL(raw string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return DefaultAPIBase, nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" {
		return "", fmt.Errorf("invalid base URL %q", raw)
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", fmt.Errorf("unsupported base URL scheme %q", u.Scheme)
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func sameOriginRedirectGuard(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 {
		return errors.New("stopped after 5 redirects")
	}
	if len(via) == 0 || via[0].URL == nil || req.URL == nil {
		return nil
	}
	orig := via[0].URL
	if !strings.EqualFold(orig.Host, req.URL.Host) {
		return errors.New("cross-host redirect blocked")
	}
	if orig.Scheme == "https" && req.URL.Scheme != "https" {
		return errors.New("https downgrade redirect blocked")
	}
	return nil
}

func (c *Client) AuthTest(ctx context.Context, botToken string) (AuthTestResult, error) {
	var resp struct {
		OK     bool   `json:"ok"`
		Error  string `json:"error"`
		Team   string `json:"team"`
		User   string `json:"user"`
		UserID string `json:"user_id"`
		BotID  string `json:"bot_id"`
	}
	if err := c.doJSON(ctx, http.MethodPost, "/auth.test", botToken, map[string]any{}, &resp); err != nil {
		return AuthTestResult{}, err
	}
	if !resp.OK {
		return AuthTestResult{}, fmt.Errorf("slack auth.test failed: %s", resp.Error)
	}
	return AuthTestResult{
		Team:   resp.Team,
		User:   resp.User,
		UserID: resp.UserID,
		BotID:  resp.BotID,
	}, nil
}

func (c *Client) OpenSocketModeURL(ctx context.Context, appToken string) (string, error) {
	var resp struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
		URL   string `json:"url"`
	}
	if err := c.doJSON(ctx, http.MethodPost, "/apps.connections.open", appToken, map[string]any{}, &resp); err != nil {
		return "", err
	}
	if !resp.OK || strings.TrimSpace(resp.URL) == "" {
		return "", fmt.Errorf("slack apps.connections.open failed: %s", resp.Error)
	}
	return resp.URL, nil
}

func (c *Client) PostMessage(
	ctx context.Context,
	botToken, channel, threadTS, text string,
	blocks []map[string]any,
) (string, error) {
	body := map[string]any{
		"channel": strings.TrimSpace(channel),
		"text":    strings.TrimSpace(text),
	}
	if ts := strings.TrimSpace(threadTS); ts != "" {
		body["thread_ts"] = ts
	}
	if len(blocks) > 0 {
		body["blocks"] = blocks
	}
	var resp struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
		TS    string `json:"ts"`
	}
	if err := c.doJSON(ctx, http.MethodPost, "/chat.postMessage", botToken, body, &resp); err != nil {
		return "", err
	}
	if !resp.OK {
		return "", fmt.Errorf("slack chat.postMessage failed: %s", resp.Error)
	}
	return resp.TS, nil
}

func (c *Client) UpdateMessage(
	ctx context.Context,
	botToken, channel, ts, text string,
	blocks []map[string]any,
) error {
	body := map[string]any{
		"channel": strings.TrimSpace(channel),
		"ts":      strings.TrimSpace(ts),
		"text":    strings.TrimSpace(text),
	}
	if len(blocks) > 0 {
		body["blocks"] = blocks
	}
	var resp struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := c.doJSON(ctx, http.MethodPost, "/chat.update", botToken, body, &resp); err != nil {
		return err
	}
	if !resp.OK {
		return fmt.Errorf("slack chat.update failed: %s", resp.Error)
	}
	return nil
}

func (c *Client) ListChannels(ctx context.Context, botToken string, limit int) ([]ChannelSummary, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	path := fmt.Sprintf("/conversations.list?types=public_channel,private_channel,im&limit=%d", limit)
	var resp struct {
		OK       bool             `json:"ok"`
		Error    string           `json:"error"`
		Channels []ChannelSummary `json:"channels"`
	}
	if err := c.doJSON(ctx, http.MethodGet, path, botToken, nil, &resp); err != nil {
		return nil, err
	}
	if !resp.OK {
		return nil, fmt.Errorf("slack conversations.list failed: %s", resp.Error)
	}
	return resp.Channels, nil
}

func (c *Client) ListHistory(ctx context.Context, botToken, channel string, limit int) ([]HistoryMessage, error) {
	ch := strings.TrimSpace(channel)
	if ch == "" {
		return nil, errors.New("channel is required")
	}
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	path := fmt.Sprintf("/conversations.history?channel=%s&limit=%d", url.QueryEscape(ch), limit)
	var resp struct {
		OK       bool             `json:"ok"`
		Error    string           `json:"error"`
		Messages []HistoryMessage `json:"messages"`
	}
	if err := c.doJSON(ctx, http.MethodGet, path, botToken, nil, &resp); err != nil {
		return nil, err
	}
	if !resp.OK {
		return nil, fmt.Errorf("slack conversations.history failed: %s", resp.Error)
	}
	return resp.Messages, nil
}

func (c *Client) buildJSONRequest(ctx context.Context, method, path, token string, body any) (*http.Request, error) {
	base := c.baseURLSnapshot()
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

func (c *Client) doJSON(ctx context.Context, method, path, token string, body any, out any) error {
	req, err := c.buildJSONRequest(ctx, method, path, token, body)
	if err != nil {
		return err
	}
	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return err
	}
	defer func() {
		if cErr := resp.Body.Close(); cErr != nil {
			slog.Debug("slack close response body failed", "err", cErr)
		}
	}()
	rawResp, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("http %d: %s", resp.StatusCode, strings.TrimSpace(string(rawResp)))
	}
	if out == nil || len(rawResp) == 0 {
		return nil
	}
	return json.Unmarshal(rawResp, out)
}
