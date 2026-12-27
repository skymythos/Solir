package feishulark

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
)

const (
	minTokenLifetimeSeconds = 300
	refreshMargin           = 2 * time.Minute
	chatPageLimit           = 100
	defaultPageSize         = 20
	messagePageLimit        = 50
)

type WSEndpointConfig struct {
	PingInterval   int `json:"PingInterval"`
	ReconnectCount int `json:"ReconnectCount"`
	ReconnectInt   int `json:"ReconnectInterval"`
}

type WSEndpoint struct {
	URL          string
	ClientConfig WSEndpointConfig
}

type ChatSummary struct {
	ChatID      string `json:"chat_id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	ChatMode    string `json:"chat_mode,omitempty"`
}

type MessageSummary struct {
	MessageID string `json:"message_id"`
	RootID    string `json:"root_id,omitempty"`
	ParentID  string `json:"parent_id,omitempty"`
	MsgType   string `json:"msg_type"`
	CreateMS  string `json:"create_time,omitempty"`
	Content   string `json:"content,omitempty"`
	SenderID  string `json:"sender_id,omitempty"`
}

type Client im.Client

func NewClient(baseURL string) *Client {
	return (*Client)(im.NewClient(baseURL))
}

func (c *Client) TenantAccessToken(ctx context.Context, appID, appSecret string) (string, error) {
	aid := strings.TrimSpace(appID)
	sec := strings.TrimSpace(appSecret)
	if aid == "" || sec == "" {
		return "", errors.New("app_id and app_secret are required")
	}
	return c.Token(ctx, aid, sec, c.requestTenantToken)
}

func (c *Client) requestTenantToken(ctx context.Context, base, aid, sec string) (string, time.Duration, error) {
	var resp struct {
		Code              int    `json:"code"`
		Msg               string `json:"msg"`
		TenantAccessToken string `json:"tenant_access_token"`
		Expire            int    `json:"expire"`
	}
	err := plugins.DoIMJSON(ctx, c.HTTPClient, base, http.MethodPost, "/open-apis/auth/v3/tenant_access_token/internal", "", map[string]string{
		"app_id":     aid,
		"app_secret": sec,
	}, &resp)
	if err != nil {
		return "", 0, err
	}
	if resp.Code != 0 || strings.TrimSpace(resp.TenantAccessToken) == "" {
		return "", 0, fmt.Errorf("feishu/lark token error (%d): %s", resp.Code, resp.Msg)
	}
	ttl := time.Duration(max(resp.Expire, minTokenLifetimeSeconds)) * time.Second
	return resp.TenantAccessToken, ttl - refreshMargin, nil
}

func (c *Client) FetchWSEndpoint(ctx context.Context, appID, appSecret string) (WSEndpoint, error) {
	aid := strings.TrimSpace(appID)
	sec := strings.TrimSpace(appSecret)
	if aid == "" || sec == "" {
		return WSEndpoint{}, errors.New("app_id and app_secret are required")
	}
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			URL          string           `json:"URL"`
			ClientConfig WSEndpointConfig `json:"ClientConfig"`
		} `json:"data"`
	}
	err := c.DoJSON(ctx, c.HTTPClient, http.MethodPost, "/callback/ws/endpoint", "", map[string]string{
		"AppID":     aid,
		"AppSecret": sec,
	}, &resp)
	if err != nil {
		return WSEndpoint{}, err
	}
	if resp.Code != 0 || strings.TrimSpace(resp.Data.URL) == "" {
		return WSEndpoint{}, fmt.Errorf("ws endpoint error (%d): %s", resp.Code, resp.Msg)
	}
	return WSEndpoint{
		URL:          resp.Data.URL,
		ClientConfig: resp.Data.ClientConfig,
	}, nil
}

func (c *Client) SendMessage(ctx context.Context, token, receiveIDType, receiveID, msgType, contentJSON string) (string, error) {
	if strings.TrimSpace(receiveIDType) == "" {
		receiveIDType = "chat_id"
	}
	path := "/open-apis/im/v1/messages?receive_id_type=" + url.QueryEscape(receiveIDType)
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			MessageID string `json:"message_id"`
		} `json:"data"`
	}
	err := c.DoJSON(ctx, c.HTTPClient, http.MethodPost, path, token, map[string]string{
		"receive_id": receiveID,
		"msg_type":   msgType,
		"content":    contentJSON,
	}, &resp)
	if err != nil {
		return "", err
	}
	if resp.Code != 0 {
		return "", fmt.Errorf("send message error (%d): %s", resp.Code, resp.Msg)
	}
	return resp.Data.MessageID, nil
}

func (c *Client) ReplyMessage(ctx context.Context, token, messageID, msgType, contentJSON string, replyInThread bool) (string, error) {
	path := fmt.Sprintf("/open-apis/im/v1/messages/%s/reply", url.PathEscape(strings.TrimSpace(messageID)))
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			MessageID string `json:"message_id"`
		} `json:"data"`
	}
	err := c.DoJSON(ctx, c.HTTPClient, http.MethodPost, path, token, map[string]any{
		"msg_type":        msgType,
		"content":         contentJSON,
		"reply_in_thread": replyInThread,
	}, &resp)
	if err != nil {
		return "", err
	}
	if resp.Code != 0 {
		return "", fmt.Errorf("reply message error (%d): %s", resp.Code, resp.Msg)
	}
	return resp.Data.MessageID, nil
}

func (c *Client) PatchCard(ctx context.Context, token, messageID, cardJSON string) error {
	path := fmt.Sprintf("/open-apis/im/v1/messages/%s", url.PathEscape(strings.TrimSpace(messageID)))
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
	}
	err := c.DoJSON(ctx, c.HTTPClient, http.MethodPatch, path, token, map[string]string{
		"content": cardJSON,
	}, &resp)
	if err != nil {
		return err
	}
	if resp.Code != 0 {
		return fmt.Errorf("patch card error (%d): %s", resp.Code, resp.Msg)
	}
	return nil
}

func (c *Client) ListChats(ctx context.Context, token string, pageSize int) ([]ChatSummary, error) {
	if pageSize <= 0 || pageSize > chatPageLimit {
		pageSize = defaultPageSize
	}
	path := fmt.Sprintf("/open-apis/im/v1/chats?page_size=%d", pageSize)
	return listItems[ChatSummary](ctx, c, path, token, "chats")
}

func (c *Client) ListMessages(ctx context.Context, token, containerID string, pageSize int) ([]MessageSummary, error) {
	if strings.TrimSpace(containerID) == "" {
		return nil, errors.New("container_id is required")
	}
	if pageSize <= 0 || pageSize > messagePageLimit {
		pageSize = defaultPageSize
	}
	path := fmt.Sprintf(
		"/open-apis/im/v1/messages?container_id_type=chat&container_id=%s&page_size=%d",
		url.QueryEscape(containerID),
		pageSize,
	)
	items, err := listItems[messageItem](ctx, c, path, token, "messages")
	if err != nil {
		return nil, err
	}
	out := make([]MessageSummary, 0, len(items))
	for _, it := range items {
		out = append(out, MessageSummary{
			MessageID: it.MessageID,
			RootID:    it.RootID,
			ParentID:  it.ParentID,
			MsgType:   it.MsgType,
			CreateMS:  it.CreateMS,
			Content:   it.Body.Content,
			SenderID:  it.Sender.ID,
		})
	}
	return out, nil
}

type messageItem struct {
	MessageID string `json:"message_id"`
	RootID    string `json:"root_id"`
	ParentID  string `json:"parent_id"`
	MsgType   string `json:"msg_type"`
	CreateMS  string `json:"create_time"`
	Body      struct {
		Content string `json:"content"`
	} `json:"body"`
	Sender struct {
		ID string `json:"id"`
	} `json:"sender"`
}

func listItems[T any](ctx context.Context, c *Client, path, token, list string) ([]T, error) {
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			Items []T `json:"items"`
		} `json:"data"`
	}
	if err := c.DoJSON(ctx, c.HTTPClient, http.MethodGet, path, token, nil, &resp); err != nil {
		return nil, err
	}
	if resp.Code != 0 {
		return nil, fmt.Errorf("list %s error (%d): %s", list, resp.Code, resp.Msg)
	}
	return resp.Data.Items, nil
}
