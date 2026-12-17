package slack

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
	OnCardAction        func(nonce bridgeindex.CardNonce, action string)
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
	selfUserID     string
	selfBotID      string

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
		r.runSocketModeLoop(ctx)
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
	botTok, _, ok := r.credentials()
	if !ok {
		return &clefpb.PluginTestConnectionResponse{
			Ok:      false,
			Message: "bot_token and app_token are required",
		}, nil
	}
	authInfo, err := r.client.AuthTest(ctx, botTok)
	if err != nil {
		r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, "", err.Error())
		return &clefpb.PluginTestConnectionResponse{Ok: false, Message: err.Error()}, nil
	}
	r.setSelfIDs(authInfo.UserID, authInfo.BotID)
	label := formatSlackAccountLabel(authInfo)
	r.setStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, label, "")
	return &clefpb.PluginTestConnectionResponse{
		Ok:           true,
		AccountLabel: label,
		Message:      "Authenticated to Slack workspace " + fallbackStr(authInfo.Team, label),
	}, nil
}

func (r *Runtime) Status(_ map[string]string, getSecret func(string) (string, bool)) *clefpb.PluginRuntimeStatus {
	r.mu.RLock()
	st := r.lastState
	label := r.accountLabel
	connMs := r.lastConnUnixMs
	errMsg := r.lastError
	r.mu.RUnlock()

	if st == clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNSPECIFIED {
		st = initialSlackState(getSecret)
	}
	return &clefpb.PluginRuntimeStatus{
		State:               st,
		AccountLabel:        label,
		LastConnectedUnixMs: connMs,
		LastError:           errMsg,
	}
}

func initialSlackState(getSecret func(string) (string, bool)) clefpb.PluginConnectionState {
	if getSecret == nil {
		return clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED
	}
	b, okB := getSecret(KeychainRefBotToken)
	a, okA := getSecret(KeychainRefAppToken)
	if okB && okA && strings.TrimSpace(b) != "" && strings.TrimSpace(a) != "" {
		return clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED
	}
	return clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED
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
		Channel string `json:"channel"`
		Text    string `json:"text"`
	}
	if strings.TrimSpace(payloadJSON) != "" {
		if err := json.Unmarshal([]byte(payloadJSON), &body); err != nil {
			return nil, err
		}
	}
	channel := fallbackStr(body.Channel, r.defaultChatID())
	if channel == "" {
		return &clefpb.PluginActionResponse{Ok: false, Message: "channel or default_chat_id is required"}, nil
	}
	ts, err := r.DeliverReply(ctx, plugins.IMDeliveryTarget{ChatID: channel}, fallbackStr(body.Text, "Solir test ping"))
	if err != nil {
		return &clefpb.PluginActionResponse{Ok: false, Message: err.Error()}, nil
	}
	return &clefpb.PluginActionResponse{Ok: true, Message: ts}, nil
}

func (r *Runtime) DeliverReply(ctx context.Context, target plugins.IMDeliveryTarget, text string) (string, error) {
	botTok, _, ok := r.credentials()
	if !ok {
		return "", errors.New("bot_token and app_token are required")
	}
	threadTS := strings.TrimSpace(target.ThreadID)
	if threadTS == "" {
		threadTS = strings.TrimSpace(target.ReplyToMessageID)
	}
	blocks := BuildReplyBlocks("Solir", text, nil)
	return r.client.PostMessage(ctx, botTok, fallbackStr(target.ChatID, r.defaultChatID()), threadTS, text, blocks)
}

func (r *Runtime) DeliverApprovalNotice(ctx context.Context, target plugins.IMDeliveryTarget, approval plugins.IMApprovalNotice) (string, error) {
	botTok, _, ok := r.credentials()
	if !ok {
		return "", errors.New("bot_token and app_token are required")
	}
	threadTS := strings.TrimSpace(target.ThreadID)
	if threadTS == "" {
		threadTS = strings.TrimSpace(target.ReplyToMessageID)
	}
	var blocks []map[string]any
	if approval.AllowInteractiveDecision {
		blocks = BuildInteractiveApprovalBlocks("Solir Approval", approval.ApprovalID, approval.Operation, approval.Summary)
	} else {
		blocks = BuildApprovalDeepLinkBlocks("Solir Approval Required", approval.Operation, approval.Summary, approval.DeepLinkURL)
	}
	return r.client.PostMessage(ctx, botTok, fallbackStr(target.ChatID, r.defaultChatID()), threadTS, approval.Summary, blocks)
}

func (r *Runtime) defaultChatID() string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return strings.TrimSpace(r.config["default_chat_id"])
}

func (r *Runtime) credentials() (string, string, bool) {
	r.mu.RLock()
	getSec := r.getSecret
	r.mu.RUnlock()
	if getSec == nil {
		return "", "", false
	}
	botTok, okB := getSec(KeychainRefBotToken)
	appTok, okA := getSec(KeychainRefAppToken)
	b := strings.TrimSpace(botTok)
	a := strings.TrimSpace(appTok)
	if !okB || !okA || b == "" || a == "" {
		return "", "", false
	}
	return b, a, true
}

func (r *Runtime) setSelfIDs(userID, botID string) {
	r.mu.Lock()
	r.selfUserID = strings.TrimSpace(userID)
	r.selfBotID = strings.TrimSpace(botID)
	r.mu.Unlock()
}

func (r *Runtime) selfIDs() (string, string) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.selfUserID, r.selfBotID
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
