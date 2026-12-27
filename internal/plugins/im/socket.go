package im

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/coder/websocket"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/ws"
)

func (s *Session) RunTextSocket(ctx context.Context, transport http.RoundTripper, wsURL, label string, onText func(context.Context, *websocket.Conn, []byte) bool) bool {
	conn, _, err := ws.Dial(ctx, wsURL, nil, transport)
	if err != nil {
		s.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, label, err.Error())
		return false
	}
	defer func() {
		if cErr := conn.CloseNow(); cErr != nil {
			slog.Debug("messaging socket close error", "plugin", s.provider.PluginID, "err", cErr)
		}
	}()

	s.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, label, "")
	for {
		kind, raw, err := conn.Read(ctx)
		if err != nil {
			if ctx.Err() == nil {
				s.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED, label, err.Error())
			}
			return true
		}
		if kind != websocket.MessageText {
			continue
		}

		if onText(ctx, conn, raw) {
			return true
		}
	}
}
