package dingtalk

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

const (
	PluginID                = "solir.dingtalk"
	DefaultAPIBase          = "https://api.dingtalk.com"
	KeychainRefClientSecret = "solir.plugin.dingtalk.client_secret"
	maxResponseBytes        = 2 << 20
)

type Client struct {
	HTTPClient *http.Client
	BaseURL    string

	tokenMu     sync.Mutex
	cachedToken string
	tokenExpiry time.Time
	cachedKey   string
}

func NewClient(baseURL string) *Client {
	return &Client{
		BaseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		HTTPClient: &http.Client{
			Timeout: 20 * time.Second,
			Transport: &http.Transport{
				Proxy: http.ProxyFromEnvironment,
			},
		},
	}
}

func ValidateBaseURL(raw string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return DefaultAPIBase, nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" {
		return "", fmt.Errorf("invalid dingtalk base URL %q", raw)
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", fmt.Errorf("unsupported dingtalk base URL scheme %q", u.Scheme)
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func (c *Client) SetBaseURL(base string) {
	c.tokenMu.Lock()
	c.BaseURL = strings.TrimRight(strings.TrimSpace(base), "/")
	c.cachedToken = ""
	c.tokenExpiry = time.Time{}
	c.tokenMu.Unlock()
}

func (c *Client) AccessToken(ctx context.Context, clientID, clientSecret string) (string, error) {
	key := clientID + "\x00" + clientSecret
	c.tokenMu.Lock()
	if c.cachedToken != "" && c.cachedKey == key && time.Now().Before(c.tokenExpiry) {
		tok := c.cachedToken
		c.tokenMu.Unlock()
		return tok, nil
	}
	base := c.BaseURL
	c.tokenMu.Unlock()

	raw, err := c.postJSON(ctx, base+"/v1.0/oauth2/accessToken", nil, map[string]string{
		"appKey":    clientID,
		"appSecret": clientSecret,
	})
	if err != nil {
		return "", err
	}
	var resp struct {
		AccessToken string `json:"accessToken"`
		ExpireIn    int64  `json:"expireIn"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", err
	}
	tok := strings.TrimSpace(resp.AccessToken)
	if tok == "" {
		return "", errors.New("dingtalk accessToken missing")
	}
	ttl := time.Duration(resp.ExpireIn) * time.Second
	if ttl <= 2*time.Minute {
		ttl = time.Hour
	} else {
		ttl -= 2 * time.Minute
	}
	c.tokenMu.Lock()
	c.cachedToken = tok
	c.cachedKey = key
	c.tokenExpiry = time.Now().Add(ttl)
	c.tokenMu.Unlock()
	return tok, nil
}

func (c *Client) OpenStreamConnection(ctx context.Context, clientID, clientSecret string) (string, error) {
	c.tokenMu.Lock()
	base := c.BaseURL
	c.tokenMu.Unlock()

	raw, err := c.postJSON(ctx, base+"/v1.0/gateway/connections/open", nil, map[string]any{
		"clientId":     clientID,
		"clientSecret": clientSecret,
		"subscriptions": []map[string]string{
			{"type": "EVENT", "topic": "*"},
			{"type": "CALLBACK", "topic": "/v1.0/im/bot/messages/get"},
			{"type": "CALLBACK", "topic": "/v1.0/card/instances/callback"},
		},
		"ua": "solir-dingtalk-plugin/1.0",
	})
	if err != nil {
		return "", err
	}
	var resp struct {
		Endpoint string `json:"endpoint"`
		Ticket   string `json:"ticket"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", fmt.Errorf("decode dingtalk connections/open: %w", err)
	}
	wsURL := strings.TrimSpace(resp.Endpoint)
	if wsURL == "" {
		return "", errors.New("dingtalk connections/open returned empty endpoint")
	}
	if ticket := strings.TrimSpace(resp.Ticket); ticket != "" {
		wsURL = appendQueryParam(wsURL, "ticket", ticket)
	}
	return wsURL, nil
}

func (c *Client) SendGroupText(ctx context.Context, clientID, clientSecret, chatID, text string) (string, error) {
	tok, err := c.AccessToken(ctx, clientID, clientSecret)
	if err != nil {
		return "", err
	}
	paramBytes, err := json.Marshal(map[string]string{"content": text})
	if err != nil {
		return "", err
	}
	c.tokenMu.Lock()
	base := c.BaseURL
	c.tokenMu.Unlock()

	headers := http.Header{"x-acs-dingtalk-access-token": []string{tok}}
	raw, err := c.postJSON(ctx, base+"/v1.0/robot/groupMessages/send", headers, map[string]any{
		"openConversationId": strings.TrimSpace(chatID),
		"robotCode":          clientID,
		"msgKey":             "sampleText",
		"msgParam":           string(paramBytes),
	})
	if err != nil {
		return "", err
	}
	return extractProcessQueryKey(raw), nil
}

func (c *Client) SendGroupActionCard(ctx context.Context, clientID, clientSecret, chatID string, card map[string]any) (string, error) {
	tok, err := c.AccessToken(ctx, clientID, clientSecret)
	if err != nil {
		return "", err
	}
	paramBytes, err := json.Marshal(card)
	if err != nil {
		return "", err
	}
	c.tokenMu.Lock()
	base := c.BaseURL
	c.tokenMu.Unlock()

	headers := http.Header{"x-acs-dingtalk-access-token": []string{tok}}
	raw, err := c.postJSON(ctx, base+"/v1.0/robot/groupMessages/send", headers, map[string]any{
		"openConversationId": strings.TrimSpace(chatID),
		"robotCode":          clientID,
		"msgKey":             "sampleActionCard6",
		"msgParam":           string(paramBytes),
		"msgtype":            "actionCard",
		"actionCard":         card,
	})
	if err != nil {
		return "", err
	}
	return extractProcessQueryKey(raw), nil
}

func BuildReplyActionCard(title, markdownText string) map[string]any {
	return map[string]any{
		"title": fallbackStr(title, "Solir Reply"),
		"text":  strings.TrimSpace(markdownText),
	}
}

func BuildApprovalActionCard(notice plugins.IMApprovalNotice) map[string]any {
	op := fallbackStr(notice.Operation, "Operation")
	summary := strings.TrimSpace(notice.Summary)
	deepLink := fallbackStr(notice.DeepLinkURL, "solir://approvals/"+strings.TrimSpace(notice.ApprovalID))
	if notice.AllowInteractiveDecision {
		body := "**Operation:** `" + op + "`\n\n" + summary +
			"\n\nSelect an action below or inspect in Solir."
		return map[string]any{
			"title":          "Solir Approval",
			"text":           body,
			"btnOrientation": "1",
			"btns": []map[string]string{
				{"title": "Approve", "actionURL": "solir://approve/" + strings.TrimSpace(notice.ApprovalID)},
				{"title": "Reject", "actionURL": "solir://reject/" + strings.TrimSpace(notice.ApprovalID)},
			},
		}
	}
	body := "**Operation:** `" + op + "`\n\n" + summary +
		"\n\nHardware-signed confirmation (INV-09) is required in Solir before execution."
	return map[string]any{
		"title":       "Solir Approval Required",
		"text":        body,
		"singleTitle": "Review in Solir",
		"singleURL":   deepLink,
	}
}

func extractProcessQueryKey(raw []byte) string {
	var resp struct {
		ProcessQueryKey string `json:"processQueryKey"`
	}
	if err := json.Unmarshal(raw, &resp); err == nil && strings.TrimSpace(resp.ProcessQueryKey) != "" {
		return strings.TrimSpace(resp.ProcessQueryKey)
	}
	return ""
}

func (c *Client) postJSON(ctx context.Context, endpoint string, headers http.Header, body any) ([]byte, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, vals := range headers {
		for _, v := range vals {
			req.Header.Add(k, v)
		}
	}
	resp, err := c.HTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("dingtalk http %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return raw, nil
}

func appendQueryParam(rawURL, key, val string) string {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	q := parsed.Query()
	q.Set(key, val)
	parsed.RawQuery = q.Encode()
	return parsed.String()
}

func fallbackStr(val, def string) string {
	if trimmed := strings.TrimSpace(val); trimmed != "" {
		return trimmed
	}
	return def
}
