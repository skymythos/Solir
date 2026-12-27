package im

import (
	"context"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

func TestStatusNeverUsesTokenAsLabel(t *testing.T) {
	var session Session
	c := NewConnection(&session, TokenPair("bot", "app"), Provider{})
	status := c.Status(nil, func(ref string) (string, bool) { return "token-" + ref, true })
	if status.State != clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED || status.AccountLabel != "" {
		t.Fatal("unexpected Slack identity before login")
	}
	status = c.Status(nil, func(ref string) (string, bool) { return "present", ref == "bot" })
	if status.State != clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED {
		t.Fatal("missing app token accepted")
	}
}

func TestReconfigureRetiresPreviousSession(t *testing.T) {
	var session Session
	started, stopped := make(chan struct{}), make(chan struct{})
	c := NewConnection(&session, AppKeys("client_id", "secret"), Provider{
		ConfigureEndpoint: func(string) {},
		Run: func(ctx context.Context) bool {
			close(started)
			<-ctx.Done()
			close(stopped)
			return true
		},
	})
	cfg := map[string]string{"client_id": "account", "default_chat_id": "chat"}
	secret := func(string) (string, bool) { return "credential", true }
	if err := c.Start(t.Context(), cfg, secret); err != nil {
		t.Fatal(err)
	}
	<-started
	cfg["default_chat_id"] = "other"
	if session.DefaultChatID() != "chat" {
		t.Fatal("caller mutated active settings")
	}
	if err := c.Reconfigure(t.Context(), cfg, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-stopped:
	default:
		t.Fatal("previous session still running")
	}
	if _, _, ok := session.Credentials(); ok {
		t.Fatal("reused old credentials")
	}
	if c.Status(cfg, secret).State != clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED {
		t.Fatal("missing credentials did not close connection")
	}
	if err := c.Stop(); err != nil {
		t.Fatal(err)
	}
}

func TestMessageUsesProviderChatField(t *testing.T) {
	for _, channel := range []bool{false, true} {
		var session Session
		var chat string
		c := NewConnection(&session, Keys{}, Provider{UseChannel: channel, Deliver: func(_ context.Context, target plugins.IMDeliveryTarget, text string) (string, error) {
			chat = target.ChatID
			return text, nil
		}})
		resp, err := c.HandleAction(t.Context(), "", "test_message", "{\"chatId\":\"one\",\"channel\":\"two\"}")
		if err != nil || !resp.Ok || resp.Message != "Solir test ping" {
			t.Fatal(resp, err)
		}
		if channel && chat != "two" || !channel && chat != "one" {
			t.Fatalf("delivery target %q", chat)
		}
	}
}
