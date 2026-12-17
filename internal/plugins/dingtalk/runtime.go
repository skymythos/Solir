package dingtalk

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
	BridgeIndex         *bridgeindex.Store
	Client              *Client
	OnInboundEvent      func(ctx context.Context, ev plugins.IMInboundEvent) error
	OnIMCardAction      func(ctx context.Context, ev plugins.IMCardActionEvent) error
	OnSessionRouteBound func(sessionID, pluginID string)
	OnStatusChanged     func()
}

type Runtime struct {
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
	client := cfg.Client
	if client == nil {
		client = NewClient(DefaultAPIBase)
	}
	return &Runtime{
		cfg:    cfg,
		client: client,
		config: make(map[string]string),
	}
}

func (r *Runtime) ID() string {
	return PluginID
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

	if base, err := ValidateBaseURL(rawBase); err == nil {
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
	clientID, clientSecret, ok := r.credentials()
	if !ok {
		return &clefpb.PluginTestConnectionResponse{
			Ok:      false,
			Message: "client_id and client_secret are required",
		}, nil
	}
	if _, err := r.client.AccessToken(ctx, clientID, clientSecret); err != nil {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, clientID, err.Error())
		return &clefpb.PluginTestConnectionResponse{Ok: false, Message: err.Error()}, nil
	}
	r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, clientID, "")
	return &clefpb.PluginTestConnectionResponse{
		Ok:           true,
		AccountLabel: clientID,
		Message:      "Connected to DingTalk Stream",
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
		clientID := strings.TrimSpace(cfg["client_id"])
		sec := ""
		if getSecret != nil {
			sec, _ = getSecret(KeychainRefClientSecret)
		}
		if clientID != "" && strings.TrimSpace(sec) != "" {
			st = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED
			label = clientID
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
	chatID := firstNonEmpty(body.ChatID, r.defaultChatID())
	if chatID == "" {
		return &clefpb.PluginActionResponse{Ok: false, Message: "chatId or default_chat_id is required"}, nil
	}
	msgID, err := r.DeliverReply(ctx, plugins.IMDeliveryTarget{ChatID: chatID}, fallbackStr(body.Text, "Solir test ping"))
	if err != nil {
		return &clefpb.PluginActionResponse{Ok: false, Message: err.Error()}, nil
	}
	return &clefpb.PluginActionResponse{Ok: true, Message: msgID}, nil
}

func (r *Runtime) DeliverReply(ctx context.Context, target plugins.IMDeliveryTarget, text string) (string, error) {
	clientID, clientSecret, ok := r.credentials()
	if !ok {
		return "", errors.New("client_id and client_secret are required")
	}
	chatID := firstNonEmpty(target.ChatID, r.defaultChatID())
	if chatID == "" {
		return "", errors.New("chat_id is required")
	}
	return r.client.SendGroupActionCard(ctx, clientID, clientSecret, chatID, BuildReplyActionCard("Solir", text))
}

func (r *Runtime) DeliverApprovalNotice(ctx context.Context, target plugins.IMDeliveryTarget, approval plugins.IMApprovalNotice) (string, error) {
	clientID, clientSecret, ok := r.credentials()
	if !ok {
		return "", errors.New("client_id and client_secret are required")
	}
	chatID := firstNonEmpty(target.ChatID, r.defaultChatID())
	if chatID == "" {
		return "", errors.New("chat_id is required")
	}
	card := BuildApprovalActionCard(approval)
	return r.client.SendGroupActionCard(ctx, clientID, clientSecret, chatID, card)
}

func (r *Runtime) defaultChatID() string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return strings.TrimSpace(r.config["default_chat_id"])
}

func (r *Runtime) credentials() (string, string, bool) {
	r.mu.RLock()
	clientID := strings.TrimSpace(r.config["client_id"])
	getSec := r.getSecret
	r.mu.RUnlock()
	if clientID == "" || getSec == nil {
		return "", "", false
	}
	sec, ok := getSec(KeychainRefClientSecret)
	if !ok || strings.TrimSpace(sec) == "" {
		return "", "", false
	}
	return clientID, strings.TrimSpace(sec), true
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
