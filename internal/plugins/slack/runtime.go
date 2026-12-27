package slack

import (
	"context"
	"errors"
	"strings"
	"sync"

	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/plugins/im"
)

type RuntimeConfig = im.RuntimeConfig[Client, struct{}]

type Runtime struct {
	cfg RuntimeConfig

	*im.Connection
	session    im.Session
	selfMu     sync.RWMutex
	selfUserID string
	selfBotID  string
}

func NewRuntime(cfg RuntimeConfig) *Runtime {
	r := &Runtime{cfg: cfg.WithClient(DefaultAPIBase, NewClient)}
	r.Connection = im.NewConnection(&r.session, im.TokenPair(KeychainRefBotToken, KeychainRefAppToken), im.Provider{
		PluginID:           PluginID,
		ConfigureEndpoint:  im.Endpoint(r.cfg.Client.SetBaseURL, DefaultAPIBase),
		Probe:              r.probe,
		MissingCredentials: "bot_token and app_token are required",
		Run:                r.runSocketModeSession,
		Deliver:            r.DeliverReply,
		OnStatusChanged:    cfg.OnStatusChanged,
		UseChannel:         true,
	})
	return r
}

func (r *Runtime) probe(ctx context.Context, botTok, _ string) (string, string, error) {
	authInfo, err := r.cfg.Client.AuthTest(ctx, botTok)
	if err != nil {
		return "", "", err
	}
	r.setSelfIDs(authInfo.UserID, authInfo.BotID)
	label := formatSlackAccountLabel(authInfo)
	return label, "Authenticated to Slack workspace " + fallbackStr(authInfo.Team, label), nil
}

func (r *Runtime) DeliverReply(ctx context.Context, target plugins.IMDeliveryTarget, text string) (string, error) {
	blocks := BuildReplyBlocks("Solir", text, nil)
	return r.post(ctx, target, text, blocks)
}

func (r *Runtime) DeliverApprovalNotice(ctx context.Context, target plugins.IMDeliveryTarget, approval plugins.IMApprovalNotice) (string, error) {
	var blocks []map[string]any
	if approval.AllowInteractiveDecision {
		blocks = BuildInteractiveApprovalBlocks("Solir Approval", approval.ApprovalID, approval.Operation, approval.Summary)
	} else {
		blocks = BuildApprovalDeepLinkBlocks("Solir Approval Required", approval.Operation, approval.Summary, approval.DeepLinkURL)
	}
	return r.post(ctx, target, approval.Summary, blocks)
}

func (r *Runtime) post(ctx context.Context, target plugins.IMDeliveryTarget, text string, blocks []map[string]any) (string, error) {
	botTok, _, ok := r.session.Credentials()
	if !ok {
		return "", errors.New("bot_token and app_token are required")
	}
	threadTS := strings.TrimSpace(target.ThreadID)
	if threadTS == "" {
		threadTS = strings.TrimSpace(target.ReplyToMessageID)
	}
	return r.cfg.Client.PostMessage(ctx, botTok, fallbackStr(target.ChatID, r.session.DefaultChatID()), threadTS, text, blocks)
}

func (r *Runtime) setSelfIDs(userID, botID string) {
	r.selfMu.Lock()
	r.selfUserID = strings.TrimSpace(userID)
	r.selfBotID = strings.TrimSpace(botID)
	r.selfMu.Unlock()
}

func (r *Runtime) selfIDs() (string, string) {
	r.selfMu.RLock()
	defer r.selfMu.RUnlock()
	return r.selfUserID, r.selfBotID
}

func formatSlackAccountLabel(authInfo AuthTestResult) string {
	team := strings.TrimSpace(authInfo.Team)
	user := strings.TrimSpace(authInfo.User)
	switch {
	case team != "" && user != "":
		return team + "/" + user
	case team != "":
		return team
	default:
		return user
	}
}
