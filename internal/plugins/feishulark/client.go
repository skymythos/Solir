package feishulark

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
			Timeout:       20 * time.Second,
			Transport:     &http.Transport{Proxy: http.ProxyFromEnvironment},
			CheckRedirect: sameOriginRedirectGuard,
		},
	}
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

func (c *Client) SetBaseURL(baseURL string) {
	c.tokenMu.Lock()
	c.BaseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	c.cachedToken = ""
	c.tokenExpiry = time.Time{}
	c.tokenMu.Unlock()
}

func (c *Client) baseURLSnapshot() string {
	c.tokenMu.Lock()
	defer c.tokenMu.Unlock()
	return c.BaseURL
}

func (c *Client) TenantAccessToken(ctx context.Context, appID, appSecret string) (string, error) {
	aid := strings.TrimSpace(appID)
	sec := strings.TrimSpace(appSecret)
	if aid == "" || sec == "" {
		return "", errors.New("app_id and app_secret are required")
	}
	cacheKey := c.baseURLSnapshot() + "|" + aid + "|" + sec
	c.tokenMu.Lock()
	if c.cachedKey == cacheKey && c.cachedToken != "" && time.Now().Add(2*time.Minute).Before(c.tokenExpiry) {
		tok := c.cachedToken
		c.tokenMu.Unlock()
		return tok, nil
	}
	c.tokenMu.Unlock()

	var resp struct {
		Code              int    `json:"code"`
		Msg               string `json:"msg"`
		TenantAccessToken string `json:"tenant_access_token"`
		Expire            int    `json:"expire"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/open-apis/auth/v3/tenant_access_token/internal", "", map[string]string{
		"app_id":     aid,
		"app_secret": sec,
	}, &resp)
	if err != nil {
		return "", err
	}
	if resp.Code != 0 || strings.TrimSpace(resp.TenantAccessToken) == "" {
		return "", fmt.Errorf("feishu/lark token error (%d): %s", resp.Code, resp.Msg)
	}
	ttl := time.Duration(max(resp.Expire, 300)) * time.Second
	c.tokenMu.Lock()
	c.cachedKey = cacheKey
	c.cachedToken = resp.TenantAccessToken
	c.tokenExpiry = time.Now().Add(ttl)
	c.tokenMu.Unlock()
	return resp.TenantAccessToken, nil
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
	err := c.doJSON(ctx, http.MethodPost, "/callback/ws/endpoint", "", map[string]string{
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
	err := c.doJSON(ctx, http.MethodPost, path, token, map[string]string{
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
	err := c.doJSON(ctx, http.MethodPost, path, token, map[string]any{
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
	err := c.doJSON(ctx, http.MethodPatch, path, token, map[string]string{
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
	if pageSize <= 0 || pageSize > 100 {
		pageSize = 20
	}
	path := fmt.Sprintf("/open-apis/im/v1/chats?page_size=%d", pageSize)
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			Items []ChatSummary `json:"items"`
		} `json:"data"`
	}
	if err := c.doJSON(ctx, http.MethodGet, path, token, nil, &resp); err != nil {
		return nil, err
	}
	if resp.Code != 0 {
		return nil, fmt.Errorf("list chats error (%d): %s", resp.Code, resp.Msg)
	}
	return resp.Data.Items, nil
}

func (c *Client) ListMessages(ctx context.Context, token, containerID string, pageSize int) ([]MessageSummary, error) {
	if strings.TrimSpace(containerID) == "" {
		return nil, errors.New("container_id is required")
	}
	if pageSize <= 0 || pageSize > 50 {
		pageSize = 20
	}
	path := fmt.Sprintf(
		"/open-apis/im/v1/messages?container_id_type=chat&container_id=%s&page_size=%d",
		url.QueryEscape(containerID),
		pageSize,
	)
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			Items []struct {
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
			} `json:"items"`
		} `json:"data"`
	}
	if err := c.doJSON(ctx, http.MethodGet, path, token, nil, &resp); err != nil {
		return nil, err
	}
	if resp.Code != 0 {
		return nil, fmt.Errorf("list messages error (%d): %s", resp.Code, resp.Msg)
	}
	out := make([]MessageSummary, 0, len(resp.Data.Items))
	for _, it := range resp.Data.Items {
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
			slog.Debug("feishulark close response body failed", "err", cErr)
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
