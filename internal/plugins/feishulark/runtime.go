package feishulark

import (
	"context"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
)

type RuntimeConfig = im.RuntimeConfig[Client, RegionSpec]

type Runtime struct {
	spec RegionSpec
	cfg  RuntimeConfig

	*im.Connection
	session im.Session
}

func NewRuntime(cfg RuntimeConfig) *Runtime {
	spec := cfg.Spec
	if spec.PluginID == "" {
		spec = RegionFeishu
	}
	r := &Runtime{cfg: cfg.WithClient(spec.APIBase, NewClient), spec: spec}
	r.Connection = im.NewConnection(&r.session, im.AppKeys("app_id", spec.KeychainAppSecretRef), im.Provider{
		PluginID:           spec.PluginID,
		ConfigureEndpoint:  im.Endpoint(r.cfg.Client.SetBaseURL, spec.APIBase),
		Probe:              r.probe,
		MissingCredentials: "app_id and app_secret are required",
		Run:                r.runWSSession,
		Deliver:            r.DeliverReply,
		OnStatusChanged:    cfg.OnStatusChanged,
	})
	return r
}

func (r *Runtime) probe(ctx context.Context, appID, appSecret string) (string, string, error) {
	tok, err := r.cfg.Client.TenantAccessToken(ctx, appID, appSecret)
	if err != nil {
		return "", "", err
	}
	if _, err := r.cfg.Client.ListChats(ctx, tok, 1); err != nil {
		return appID, "Tenant access token verified for " + r.spec.DisplayName, nil
	}
	return appID, "Connected to " + r.spec.DisplayName, nil
}

func (r *Runtime) DeliverReply(ctx context.Context, target plugins.IMDeliveryTarget, text string) (string, error) {
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return "", err
	}
	cardJSON, err := BuildReplyCard("Solir", text, nil)
	if err != nil {
		return "", err
	}
	return r.sendCard(ctx, tok, target, cardJSON)
}

func (r *Runtime) DeliverApprovalNotice(ctx context.Context, target plugins.IMDeliveryTarget, approval plugins.IMApprovalNotice) (string, error) {
	tok, err := r.tenantToken(ctx)
	if err != nil {
		return "", err
	}
	var cardJSON string
	if approval.AllowInteractiveDecision {
		cardJSON, err = BuildInteractiveApprovalCard("Solir Approval", approval.ApprovalID, approval.Operation, approval.Summary, approval.DeepLinkURL)
	} else {
		cardJSON, err = BuildApprovalDeepLinkCard("Solir Approval Required", approval.Operation, approval.Summary, approval.DeepLinkURL)
	}
	if err != nil {
		return "", err
	}
	return r.sendCard(ctx, tok, target, cardJSON)
}

func (r *Runtime) tenantToken(ctx context.Context) (string, error) {
	appID, appSecret, ok := r.session.Credentials()
	if !ok {
		return "", errors.New("app_id and app_secret are required")
	}
	return r.cfg.Client.TenantAccessToken(ctx, appID, appSecret)
}

func (r *Runtime) sendCard(ctx context.Context, tok string, target plugins.IMDeliveryTarget, cardJSON string) (string, error) {
	if replyTo := strings.TrimSpace(target.ReplyToMessageID); replyTo != "" {
		return r.cfg.Client.ReplyMessage(ctx, tok, replyTo, "interactive", cardJSON, true)
	}
	chatID := fallbackTitle(target.ChatID, r.session.DefaultChatID())
	return r.cfg.Client.SendMessage(ctx, tok, "chat_id", chatID, "interactive", cardJSON)
}
