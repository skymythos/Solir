package connector

import (
	"context"
	"net/http"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/wsclient"
)

const wsGUID = wsclient.WSGUID

type wsConn struct {
	inner *wsclient.Conn
}

func dialTunnelWS(ctx context.Context, tunnelURL, bearer string) (*wsConn, error) {
	headers := http.Header{}
	headers.Set("Authorization", "Bearer "+strings.TrimSpace(bearer))
	conn, err := wsclient.Dial(ctx, tunnelURL, headers)
	if err != nil {
		return nil, err
	}
	return &wsConn{inner: conn}, nil
}

func (w *wsConn) Close() error {
	return w.inner.Close()
}

func (w *wsConn) WriteText(ctx context.Context, payload []byte) error {
	return w.inner.WriteText(ctx, payload)
}

func (w *wsConn) ReadText(ctx context.Context) ([]byte, error) {
	return w.inner.ReadText(ctx)
}
