package feishulark

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

type RuntimeConfig struct {
	Spec                RegionSpec
	BridgeIndex         *bridgeindex.Store
	Client              *Client
	OnInboundEvent      func(ctx context.Context, ev plugins.IMInboundEvent) error
	OnCardAction        func(nonce bridgeindex.CardNonce, action string)
	OnIMCardAction      func(ctx context.Context, ev plugins.IMCardActionEvent) error
	OnSessionRouteBound func(sessionID, pluginID string)
	OnStatusChanged     func()
}

type Runtime struct {
	spec   RegionSpec
	cfg    RuntimeConfig
	client *Client

	mu             sync.RWMutex
	config         map[string]string
	getSecret      func(string) (string, bool)
	lastState      clefpb.PluginConnectionState
	accountLabel   string
	lastConnUnixMs int64
	lastError      string

	loopMu     sync.Mutex
	loopCancel context.CancelFunc
	loopDone   chan struct{}
}

func NewRuntime(cfg RuntimeConfig) *Runtime {
	spec := cfg.Spec
	if spec.PluginID == "" {
		spec = RegionFeishu
	}
	client := cfg.Client
	if client == nil {
		client = NewClient(spec.APIBase)
	}
	return &Runtime{
		spec:   spec,
		cfg:    cfg,
		client: client,
		config: make(map[string]string),
	}
}

func (r *Runtime) ID() string {
	return r.spec.PluginID
}

func (r *Runtime) Start(ctx context.Context, cfg map[string]string, getSecret func(string) (string, bool)) error {
	r.applyConfig(cfg, getSecret)
	if _, _, ok := r.credentials(); !ok {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED, "", "")
		return nil
	}
	r.startLoop(ctx)
	return nil
}

func (r *Runtime) Stop() error {
	r.stopLoop()
	r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED, "", "")
	return nil
}

func (r *Runtime) Reconfigure(ctx context.Context, cfg map[string]string, getSecret func(string) (string, bool)) error {
	r.stopLoop()
	return r.Start(ctx, cfg, getSecret)
}

func (r *Runtime) applyConfig(cfg map[string]string, getSecret func(string) (string, bool)) {
	r.mu.Lock()
	r.config = make(map[string]string, len(cfg))
	maps.Copy(r.config, cfg)
	r.getSecret = getSecret
	rawBase := r.config["base_url"]
	r.mu.Unlock()

	if base, err := ValidateBaseURL(rawBase, r.spec.APIBase); err == nil {
		r.client.SetBaseURL(base)
	}
}

func (r *Runtime) startLoop(parentCtx context.Context) {
	r.stopLoop()
	ctx, cancel := context.WithCancel(parentCtx)
	done := make(chan struct{})
	r.loopMu.Lock()
	r.loopCancel = cancel
	r.loopDone = done
	r.loopMu.Unlock()
	go func() {
		defer close(done)
		r.runWSLoop(ctx)
	}()
}

func (r *Runtime) stopLoop() {
	r.loopMu.Lock()
	cancel := r.loopCancel
	done := r.loopDone
	r.loopCancel = nil
	r.loopDone = nil
	r.loopMu.Unlock()
	if cancel != nil {
		cancel()
	}
	if done != nil {
		<-done
	}
}

func (r *Runtime) TestConnection(
	ctx context.Context,
	cfg map[string]string,
	getSecret func(string) (string, bool),
) (*clefpb.PluginTestConnectionResponse, error) {
	r.applyConfig(cfg, getSecret)
	appID, appSecret, ok := r.credentials()
	if !ok {
		return &clefpb.PluginTestConnectionResponse{
			Ok:      false,
			Message: "app_id and app_secret are required",
		}, nil
	}
	tok, err := r.client.TenantAccessToken(ctx, appID, appSecret)
	if err != nil {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, "", err.Error())
		return &clefpb.PluginTestConnectionResponse{Ok: false, Message: err.Error()}, nil
	}
	chats, err := r.client.ListChats(ctx, tok, 1)
	if err != nil {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, appID, "")
		return &clefpb.PluginTestConnectionResponse{
			Ok:           true,
			AccountLabel: appID,
			Message:      "Tenant access token verified for " + r.spec.DisplayName,
		}, nil
	}
	_ = chats
	r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, appID, "")
	return &clefpb.PluginTestConnectionResponse{
		Ok:           true,
		AccountLabel: appID,
		Message:      "Connected to " + r.spec.DisplayName,
	}, nil
}

func (r *Runtime) Status(cfg map[string]string, getSecret func(string) (string, bool)) *clefpb.PluginRuntimeStatus {
	r.mu.RLock()
	st := r.lastState
	label := r.accountLabel
	connMs := r.lastConnUnixMs
	errMsg := r.lastError
	r.mu.RUnlock()

	if st == clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNSPECIFIED {
		appID := strings.TrimSpace(cfg["app_id"])
		sec := ""
		if getSecret != nil {
			sec, _ = getSecret(r.spec.KeychainAppSecretRef)
		}
		if appID != "" && strings.TrimSpace(sec) != "" {
			st = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED
			label = appID
		} else {
			st = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED
		}
	}
	return &clefpb.PluginRuntimeStatus{
		State:               st,
		AccountLabel:        label,
		LastConnectedUnixMs: connMs,
		LastError:           errMsg,
	}
}

func (r *Runtime) Tools() []plugins.PluginToolSpec {
	return r.buildToolSpecs()
}

func (r *Runtime) HandleAction(ctx context.Context, panelID, action, payloadJSON string) (*clefpb.PluginActionResponse, error) {
	if action != "test_message" {
		return &clefpb.PluginActionResponse{
			Ok:      true,
			Message: panelID + ":" + action,
		}, nil
	}
	var body struct {
		ChatID string `json:"chatId"`
		Text   string `json:"text"`
	}
	if strings.TrimSpace(payloadJSON) != "" {
		if err := json.Unmarshal([]byte(payloadJSON), &body); err != nil {
			return nil, err
		}
	}
	chatID := fallbackTitle(body.ChatID, r.defaultChatID())
	if chatID == "" {
		return &clefpb.PluginActionResponse{Ok: false, Message: "chatId or default_chat_id is required"}, nil
	}
	msgID, err := r.DeliverReply(ctx, plugins.IMDeliveryTarget{ChatID: chatID}, fallbackTitle(body.Text, "Solir test ping"))
	if err != nil {
		return &clefpb.PluginActionResponse{Ok: false, Message: err.Error()}, nil
	}
	return &clefpb.PluginActionResponse{Ok: true, Message: msgID}, nil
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
	if replyTo := strings.TrimSpace(target.ReplyToMessageID); replyTo != "" {
		return r.client.ReplyMessage(ctx, tok, replyTo, "interactive", cardJSON, true)
	}
	chatID := fallbackTitle(target.ChatID, r.defaultChatID())
	return r.client.SendMessage(ctx, tok, "chat_id", chatID, "interactive", cardJSON)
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
	if replyTo := strings.TrimSpace(target.ReplyToMessageID); replyTo != "" {
		return r.client.ReplyMessage(ctx, tok, replyTo, "interactive", cardJSON, true)
	}
	chatID := fallbackTitle(target.ChatID, r.defaultChatID())
	return r.client.SendMessage(ctx, tok, "chat_id", chatID, "interactive", cardJSON)
}

func (r *Runtime) defaultChatID() string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return strings.TrimSpace(r.config["default_chat_id"])
}

func (r *Runtime) credentials() (string, string, bool) {
	r.mu.RLock()
	appID := strings.TrimSpace(r.config["app_id"])
	getSec := r.getSecret
	r.mu.RUnlock()
	if appID == "" || getSec == nil {
		return "", "", false
	}
	sec, ok := getSec(r.spec.KeychainAppSecretRef)
	if !ok || strings.TrimSpace(sec) == "" {
		return "", "", false
	}
	return appID, strings.TrimSpace(sec), true
}

func (r *Runtime) tenantToken(ctx context.Context) (string, error) {
	appID, appSecret, ok := r.credentials()
	if !ok {
		return "", errors.New("app_id and app_secret are required")
	}
	return r.client.TenantAccessToken(ctx, appID, appSecret)
}

func (r *Runtime) setStatus(state clefpb.PluginConnectionState, accountLabel, lastErr string) {
	r.mu.Lock()
	changed := r.lastState != state || r.lastError != lastErr || (accountLabel != "" && r.accountLabel != accountLabel)
	r.lastState = state
	if accountLabel != "" {
		r.accountLabel = accountLabel
	}
	if state == clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED {
		r.lastConnUnixMs = time.Now().UTC().UnixMilli()
	}
	r.lastError = lastErr
	r.mu.Unlock()
	if changed && r.cfg.OnStatusChanged != nil {
		r.cfg.OnStatusChanged()
	}
}
