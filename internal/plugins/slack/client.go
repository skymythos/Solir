package slack

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
)

const (
	channelLimit        = 200
	defaultChannelLimit = 50
	messageLimit        = 100
	defaultMessageLimit = 20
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

type Client im.Client

func NewClient(baseURL string) *Client {
	if strings.Trim(strings.TrimSpace(baseURL), "/") == "" {
		baseURL = DefaultAPIBase
	}
	return (*Client)(im.NewClient(baseURL))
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
	if err := c.DoJSON(ctx, c.HTTPClient, http.MethodPost, "/auth.test", botToken, map[string]any{}, &resp); err != nil {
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
	if err := c.DoJSON(ctx, c.HTTPClient, http.MethodPost, "/apps.connections.open", appToken, map[string]any{}, &resp); err != nil {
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
	if err := c.DoJSON(ctx, c.HTTPClient, http.MethodPost, "/chat.postMessage", botToken, body, &resp); err != nil {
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
	if err := c.DoJSON(ctx, c.HTTPClient, http.MethodPost, "/chat.update", botToken, body, &resp); err != nil {
		return err
	}
	if !resp.OK {
		return fmt.Errorf("slack chat.update failed: %s", resp.Error)
	}
	return nil
}

type conversationPage struct {
	OK       bool             `json:"ok"`
	Error    string           `json:"error"`
	Channels []ChannelSummary `json:"channels"`
	Messages []HistoryMessage `json:"messages"`
}

func (c *Client) conversation(ctx context.Context, botToken, method, params string) (conversationPage, error) {
	var resp conversationPage
	path := "/conversations." + method + "?" + params
	if err := c.DoJSON(ctx, c.HTTPClient, http.MethodGet, path, botToken, nil, &resp); err != nil {
		return resp, err
	}
	if !resp.OK {
		return resp, fmt.Errorf("slack conversations.%s failed: %s", method, resp.Error)
	}
	return resp, nil
}

func (c *Client) ListChannels(ctx context.Context, botToken string, limit int) ([]ChannelSummary, error) {
	if limit <= 0 || limit > channelLimit {
		limit = defaultChannelLimit
	}
	page, err := c.conversation(ctx, botToken, "list", fmt.Sprintf("types=public_channel,private_channel,im&limit=%d", limit))
	if err != nil {
		return nil, err
	}
	return page.Channels, nil
}

func (c *Client) ListHistory(ctx context.Context, botToken, channel string, limit int) ([]HistoryMessage, error) {
	ch := strings.TrimSpace(channel)
	if ch == "" {
		return nil, errors.New("channel is required")
	}
	if limit <= 0 || limit > messageLimit {
		limit = defaultMessageLimit
	}
	page, err := c.conversation(ctx, botToken, "history", fmt.Sprintf("channel=%s&limit=%d", url.QueryEscape(ch), limit))
	if err != nil {
		return nil, err
	}
	return page.Messages, nil
}
