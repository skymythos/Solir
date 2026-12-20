package ws

import (
	"context"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

const (
	DialTimeout    = 15 * time.Second
	maxMessageSize = 4 << 20
)

func Dial(ctx context.Context, target string, headers http.Header, transport http.RoundTripper) (*websocket.Conn, int, error) {
	if transport == nil {
		transport = &http.Transport{}
	}
	client := &http.Client{
		Transport:     transport,
		Timeout:       DialTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	conn, resp, err := websocket.Dial(ctx, target, &websocket.DialOptions{
		HTTPClient: client,
		HTTPHeader: headers,
	})
	if err != nil {
		if resp == nil {
			return nil, 0, err
		}
		if resp.Body != nil {
			defer func() { _ = resp.Body.Close() }()
		}
		return nil, resp.StatusCode, err
	}
	conn.SetReadLimit(maxMessageSize)
	return conn, http.StatusSwitchingProtocols, nil
}
