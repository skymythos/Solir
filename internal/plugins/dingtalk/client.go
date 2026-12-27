package dingtalk

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/httpbody"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
)

const refreshMargin = 2 * time.Minute

const (
	PluginID                = "solir.dingtalk"
	DefaultAPIBase          = "https://api.dingtalk.com"
	KeychainRefClientSecret = "solir.plugin.dingtalk.client_secret"
	maxResponseBytes        = 2 << 20
)

type Client im.Client

func NewClient(baseURL string) *Client {
	return (*Client)(im.NewClient(baseURL))
}

func (c *Client) AccessToken(ctx context.Context, clientID, clientSecret string) (string, error) {
	return c.Token(ctx, clientID, clientSecret, c.requestAccessToken)
}

func (c *Client) requestAccessToken(ctx context.Context, base, clientID, clientSecret string) (string, time.Duration, error) {
	raw, err := c.postJSON(ctx, base+"/v1.0/oauth2/accessToken", nil, map[string]string{
		"appKey":    clientID,
		"appSecret": clientSecret,
	})
	if err != nil {
		return "", 0, err
	}
	var resp struct {
		AccessToken string `json:"accessToken"`
		ExpireIn    int64  `json:"expireIn"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return "", 0, err
	}
	tok := strings.TrimSpace(resp.AccessToken)
	if tok == "" {
		return "", 0, errors.New("dingtalk accessToken missing")
	}
	ttl := time.Duration(resp.ExpireIn) * time.Second
	if ttl <= refreshMargin {
		ttl = time.Hour
	} else {
		ttl -= refreshMargin
	}
	return tok, ttl, nil
}

func (c *Client) OpenStreamConnection(ctx context.Context, clientID, clientSecret string) (string, error) {
	base := c.Base()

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
	return c.sendGroup(ctx, clientID, clientSecret, chatID, "sampleText", map[string]string{"content": text})
}

func (c *Client) SendGroupActionCard(ctx context.Context, clientID, clientSecret, chatID string, card map[string]any) (string, error) {
	return c.sendGroup(ctx, clientID, clientSecret, chatID, "sampleActionCard6", card)
}

func (c *Client) sendGroup(ctx context.Context, clientID, clientSecret, chatID, key string, payload any) (string, error) {
	base := c.Base()
	tok, err := c.AccessToken(ctx, clientID, clientSecret)
	if err != nil {
		return "", err
	}
	if base != c.Base() {
		return "", errors.New("dingtalk endpoint changed during send")
	}
	params, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	headers := http.Header{"x-acs-dingtalk-access-token": []string{tok}}
	body := map[string]any{"openConversationId": strings.TrimSpace(chatID), "robotCode": clientID, "msgKey": key, "msgParam": string(params)}
	if key == "sampleActionCard6" {
		body["msgtype"] = "actionCard"
		body["actionCard"] = payload
	}
	raw, err := c.postJSON(ctx, base+"/v1.0/robot/groupMessages/send", headers, body)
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
	status, raw, err := httpbody.Do(c.HTTPClient, req, maxResponseBytes)
	if err != nil {
		return nil, err
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("dingtalk http %d: %s", status, strings.TrimSpace(string(raw)))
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
