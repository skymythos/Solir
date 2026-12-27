package im

import (
	"context"
	"encoding/json"
	"maps"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
)

const connectionTestMessage = "test_message"

type RuntimeConfig[C, R any] struct {
	Spec                R
	BridgeIndex         *bridgeindex.Store
	Client              *C
	OnInboundEvent      func(ctx context.Context, ev plugins.IMInboundEvent) error
	OnCardAction        func(nonce bridgeindex.CardNonce, action string)
	OnIMCardAction      func(ctx context.Context, ev plugins.IMCardActionEvent) error
	OnSessionRouteBound func(sessionID, pluginID string)
	OnStatusChanged     func()
}

func (cfg RuntimeConfig[C, R]) WithClient(base string, newClient func(string) *C) RuntimeConfig[C, R] {
	if cfg.Client == nil {
		cfg.Client = newClient(base)
	}
	return cfg
}

type secretLookup = func(string) (string, bool)

type Keys struct {
	accountField string
	tokenRef     string
	secretRef    string
}

func AppKeys(field, secretRef string) Keys {
	return Keys{accountField: field, secretRef: secretRef}
}

func TokenPair(first, second string) Keys {
	return Keys{tokenRef: first, secretRef: second}
}

func (k Keys) resolve(config map[string]string, secret secretLookup) (string, string, bool) {
	if secret == nil {
		return "", "", false
	}
	id, ok := config[k.accountField]
	if k.tokenRef != "" {
		id, ok = secret(k.tokenRef)
	}
	id = strings.TrimSpace(id)
	if !ok || id == "" {
		return "", "", false
	}
	value, ok := secret(k.secretRef)
	value = strings.TrimSpace(value)
	if !ok || value == "" {
		return "", "", false
	}
	return id, value, true
}

type Provider struct {
	Probe              func(context.Context, string, string) (string, string, error)
	MissingCredentials string
	PluginID           string
	ConfigureEndpoint  func(string)
	Run                func(context.Context) bool
	Deliver            func(context.Context, plugins.IMDeliveryTarget, string) (string, error)
	OnStatusChanged    func()
	UseChannel         bool
}

type Session struct {
	keys          Keys
	provider      Provider
	mu            sync.RWMutex
	config        map[string]string
	getSecret     secretLookup
	state         clefpb.PluginConnectionState
	label         string
	lastConnected int64
	lastError     string
}

type Connection struct {
	session *Session
	loop    plugins.ConnectionLoop
}

func NewConnection(s *Session, keys Keys, provider Provider) *Connection {
	s.keys = keys
	s.provider = provider
	return &Connection{session: s}
}

func (c *Connection) ID() string { return c.session.provider.PluginID }

func (c *Connection) Start(ctx context.Context, cfg map[string]string, secret secretLookup) error {
	s := c.session
	s.Configure(cfg, secret)
	if _, _, ok := s.Credentials(); !ok {
		c.loop.Stop()
		s.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED, "", "")
		return nil
	}
	c.loop.Start(ctx, s.provider.Run)
	return nil
}

func (c *Connection) Stop() error {
	c.loop.Stop()
	c.session.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED, "", "")
	return nil
}

func (c *Connection) Reconfigure(ctx context.Context, cfg map[string]string, secret secretLookup) error {
	c.loop.Stop()
	return c.Start(ctx, cfg, secret)
}

func (s *Session) Configure(cfg map[string]string, secret secretLookup) {
	config := maps.Clone(cfg)
	s.mu.Lock()
	s.config = config
	s.getSecret = secret
	s.mu.Unlock()
	s.provider.ConfigureEndpoint(config["base_url"])
}

func (s *Session) Credentials() (string, string, bool) {
	s.mu.RLock()
	config, secret := s.config, s.getSecret
	s.mu.RUnlock()
	return s.keys.resolve(config, secret)
}

func (s *Session) DefaultChatID() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return strings.TrimSpace(s.config["default_chat_id"])
}

func (s *Session) InboundPolicy(allowList string) (string, string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return strings.TrimSpace(s.config["dm_policy"]), strings.TrimSpace(s.config[allowList])
}

func (s *Session) SetStatus(state clefpb.PluginConnectionState, label, lastErr string) {
	s.mu.Lock()
	changed := s.state != state || s.lastError != lastErr || (label != "" && s.label != label)
	s.state = state
	if label != "" {
		s.label = label
	}
	if state == clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED {
		s.lastConnected = time.Now().UTC().UnixMilli()
	}
	s.lastError = lastErr
	s.mu.Unlock()
	if changed && s.provider.OnStatusChanged != nil {
		s.provider.OnStatusChanged()
	}
}

func (c *Connection) Status(config map[string]string, secret secretLookup) *clefpb.PluginRuntimeStatus {
	s := c.session
	s.mu.RLock()
	status := &clefpb.PluginRuntimeStatus{State: s.state, AccountLabel: s.label, LastConnectedUnixMs: s.lastConnected, LastError: s.lastError}
	s.mu.RUnlock()
	if status.State != clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNSPECIFIED {
		return status
	}
	keys := s.keys
	id, _, ok := keys.resolve(config, secret)
	if !ok {
		status.State = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED
		return status
	}
	status.State = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_DISCONNECTED
	if keys.accountField != "" {
		status.AccountLabel = id
	}
	return status
}

func (c *Connection) TestConnection(ctx context.Context, cfg map[string]string, secret secretLookup) (*clefpb.PluginTestConnectionResponse, error) {
	s := c.session
	s.Configure(cfg, secret)
	first, second, ok := s.Credentials()
	if !ok {
		return &clefpb.PluginTestConnectionResponse{Message: s.provider.MissingCredentials}, nil
	}
	label, message, err := s.provider.Probe(ctx, first, second)
	if err != nil {
		s.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR, label, err.Error())
		return &clefpb.PluginTestConnectionResponse{Message: err.Error()}, nil
	}
	s.SetStatus(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, label, "")
	return &clefpb.PluginTestConnectionResponse{Ok: true, AccountLabel: label, Message: message}, nil
}

func (c *Connection) HandleAction(ctx context.Context, panelID, action, payloadJSON string) (*clefpb.PluginActionResponse, error) {
	if action != connectionTestMessage {
		return &clefpb.PluginActionResponse{Ok: true, Message: panelID + ":" + action}, nil
	}
	var body struct {
		ChatID  string `json:"chatId"`
		Channel string `json:"channel"`
		Text    string `json:"text"`
	}
	if strings.TrimSpace(payloadJSON) != "" {
		if err := json.Unmarshal([]byte(payloadJSON), &body); err != nil {
			return nil, err
		}
	}
	id, field := body.ChatID, "chatId"
	if c.session.provider.UseChannel {
		id, field = body.Channel, "channel"
	}
	chat := strings.TrimSpace(id)
	if chat == "" {
		chat = c.session.DefaultChatID()
	}
	if chat == "" {
		return &clefpb.PluginActionResponse{Message: field + " or default_chat_id is required"}, nil
	}
	text := strings.TrimSpace(body.Text)
	if text == "" {
		text = "Solir test ping"
	}
	msg, err := c.session.provider.Deliver(ctx, plugins.IMDeliveryTarget{ChatID: chat}, text)
	if err != nil {
		return &clefpb.PluginActionResponse{Message: err.Error()}, nil
	}
	return &clefpb.PluginActionResponse{Ok: true, Message: msg}, nil
}
