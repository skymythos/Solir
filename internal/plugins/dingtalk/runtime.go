package dingtalk

import (
	"context"
	"errors"

	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
)

type RuntimeConfig = im.RuntimeConfig[Client, struct{}]

type Runtime struct {
	cfg RuntimeConfig

	*im.Connection
	session im.Session
}

func NewRuntime(cfg RuntimeConfig) *Runtime {
	r := &Runtime{cfg: cfg.WithClient(DefaultAPIBase, NewClient)}
	r.Connection = im.NewConnection(&r.session, im.AppKeys("client_id", KeychainRefClientSecret), im.Provider{
		PluginID:           PluginID,
		ConfigureEndpoint:  im.Endpoint(r.cfg.Client.SetBaseURL, DefaultAPIBase),
		Probe:              r.probe,
		MissingCredentials: "client_id and client_secret are required",
		Run:                r.runWSSession,
		Deliver:            r.DeliverReply,
		OnStatusChanged:    cfg.OnStatusChanged,
	})
	return r
}

func (r *Runtime) probe(ctx context.Context, clientID, clientSecret string) (string, string, error) {
	_, err := r.cfg.Client.AccessToken(ctx, clientID, clientSecret)
	return clientID, "Connected to DingTalk Stream", err
}

func (r *Runtime) DeliverReply(ctx context.Context, target plugins.IMDeliveryTarget, text string) (string, error) {
	return r.deliver(ctx, target, BuildReplyActionCard("Solir", text))
}

func (r *Runtime) DeliverApprovalNotice(ctx context.Context, target plugins.IMDeliveryTarget, approval plugins.IMApprovalNotice) (string, error) {
	return r.deliver(ctx, target, BuildApprovalActionCard(approval))
}
func (r *Runtime) deliver(ctx context.Context, target plugins.IMDeliveryTarget, card map[string]any) (string, error) {
	clientID, clientSecret, ok := r.session.Credentials()
	if !ok {
		return "", errors.New("client_id and client_secret are required")
	}
	chatID := firstNonEmpty(target.ChatID, r.session.DefaultChatID())
	if chatID == "" {
		return "", errors.New("chat_id is required")
	}
	return r.cfg.Client.SendGroupActionCard(ctx, clientID, clientSecret, chatID, card)
}
