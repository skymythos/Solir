package im

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

const (
	ProviderFeishu   = "feishu"
	ProviderSlack    = "slack"
	ProviderDingTalk = "dingtalk"

	StateDisabled   = "disabled"
	StateConnecting = "connecting"
	StateConnected  = "connected"
	StateError      = "error"

	SecretKeyPrefix          = "im:"
	defaultReconnectInterval = 3 * time.Second
	defaultHTTPTimeout       = 15 * time.Second
	maxIMHTTPResponseBytes   = 2 << 20
)

var errIMReconnectRequested = errors.New("im peer requested reconnect")

type ChannelConfig struct {
	ID                      string `json:"id"`
	Provider                string `json:"provider"`
	DisplayName             string `json:"displayName"`
	AppID                   string `json:"appId"`
	DefaultChatID           string `json:"defaultChatId"`
	DefaultProjectID        string `json:"defaultProjectId"`
	Locale                  string `json:"locale"`
	Enabled                 bool   `json:"enabled"`
	AllowNonRedlineApproval bool   `json:"allowNonRedlineApproval"`
	CredentialKeyRef        string `json:"credentialKeyRef"`
	EndpointOverride        string `json:"endpointOverride,omitempty"`
	UpdatedAt               string `json:"updatedAt,omitempty"`
}

type ChannelStatus struct {
	Config          ChannelConfig
	HasCredentials  bool
	ConnectionState string
	LastError       string
}

type ApprovalNotifyInput struct {
	ApprovalID  string
	ProjectID   string
	SessionID   string
	RunID       string
	Action      string
	ImpactScope string
	RiskLevel   string
}

type CardActionEvent struct {
	ChannelID  string
	Provider   string
	ChatID     string
	ProjectID  string
	TargetID   string
	Decision   string
	Actor      string
	Comment    string
	EnvelopeID string
	MessageID  string
}

type ManagerConfig struct {
	LookupSecret      func(key string) (string, bool)
	HostLocale        func() string
	OnInboundMessage  func(ctx context.Context, msg InboundMessage) (string, error)
	OnCardAction      func(ctx context.Context, ev CardActionEvent) error
	OnStateChanged    func()
	HTTPClient        *http.Client
	WSDialConfig      WSDialConfig
	ReconnectInterval time.Duration
}

type managedChannel struct {
	cfg       ChannelConfig
	state     string
	lastError string
	running   bool
	cancel    context.CancelFunc
	done      chan struct{}
	conn      *WSConn
}

type channelStopHandle struct {
	cancel context.CancelFunc
	conn   *WSConn
	done   chan struct{}
}

type resolvedChannelCreds struct {
	Primary  string
	BotToken string
}

type Manager struct {
	cfg        ManagerConfig
	httpClient *http.Client
	transport  *http.Transport
	ctx        context.Context
	cancel     context.CancelFunc
	seq        atomic.Int64
	wg         sync.WaitGroup

	mu       sync.Mutex
	closed   bool
	channels map[string]*managedChannel
}

func ChannelSecretKey(channelID string) string {
	return SecretKeyPrefix + strings.TrimSpace(channelID)
}

func NormalizeProvider(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case ProviderFeishu:
		return ProviderFeishu, nil
	case ProviderSlack:
		return ProviderSlack, nil
	case ProviderDingTalk:
		return ProviderDingTalk, nil
	default:
		return "", fmt.Errorf("invalid IM provider %q (supported: feishu, slack, dingtalk)", raw)
	}
}

func NewManager(cfg ManagerConfig) *Manager {
	if cfg.ReconnectInterval <= 0 {
		cfg.ReconnectInterval = defaultReconnectInterval
	}
	client, transport := buildIMHTTPClient(cfg)
	ctx, cancel := context.WithCancel(context.Background())
	return &Manager{
		cfg:        cfg,
		httpClient: client,
		transport:  transport,
		ctx:        ctx,
		cancel:     cancel,
		channels:   make(map[string]*managedChannel),
	}
}

func buildIMHTTPClient(cfg ManagerConfig) (*http.Client, *http.Transport) {
	if cfg.HTTPClient != nil {
		return cfg.HTTPClient, nil
	}
	dialFn := (&net.Dialer{Timeout: defaultWSDialTimeout}).DialContext
	if !cfg.WSDialConfig.AllowTestLoopback {
		dialFn = dialPublicIMTCP
	}
	tr := &http.Transport{
		Proxy:             http.ProxyFromEnvironment,
		DisableKeepAlives: true,
		TLSClientConfig:   cloneWSTLSConfig(cfg.WSDialConfig.TLSConfig, ""),
		DialContext:       dialFn,
	}
	client := &http.Client{
		Transport: tr,
		Timeout:   defaultHTTPTimeout,
	}
	if !cfg.WSDialConfig.AllowTestLoopback {
		client.CheckRedirect = checkPublicIMRedirect
	}
	return client, tr
}

func dialPublicIMTCP(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	safeAddr, err := resolvePublicDialAddr(ctx, host, port)
	if err != nil {
		return nil, err
	}
	dialer := &net.Dialer{Timeout: defaultWSDialTimeout}
	return dialer.DialContext(ctx, network, safeAddr)
}

func checkPublicIMRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 {
		return errors.New("stopped after 5 redirects")
	}
	return sandbox.ValidatePublicURL(req.URL.String())
}

func (m *Manager) Close() error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	m.closed = true
	handles := make([]channelStopHandle, 0, len(m.channels))
	for _, ch := range m.channels {
		handles = append(handles, detachChannelRunnerLocked(ch))
	}
	m.mu.Unlock()

	m.cancel()
	for _, h := range handles {
		stopChannelHandle(h)
	}
	m.wg.Wait()
	if m.transport != nil {
		m.transport.CloseIdleConnections()
	}
	return nil
}

func (m *Manager) LoadPersisted(configs []ChannelConfig) {
	for _, raw := range configs {
		normalized, err := m.normalizeChannelConfig(raw, "")
		if err != nil {
			slog.Debug("skip invalid persisted im channel", "id", raw.ID, "err", err)
			continue
		}
		if _, upsertErr := m.UpsertChannel(normalized); upsertErr != nil {
			slog.Debug("load persisted im channel failed", "id", normalized.ID, "err", upsertErr)
		}
	}
}

func (m *Manager) UpsertChannel(raw ChannelConfig) (ChannelStatus, error) {
	normalized, err := m.normalizeChannelConfig(raw, "")
	if err != nil {
		return ChannelStatus{}, err
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return ChannelStatus{}, errors.New("im manager is closed")
	}
	existing := m.channels[normalized.ID]
	var prevHandle channelStopHandle
	if existing != nil {
		if normalized.EndpointOverride == "" {
			normalized.EndpointOverride = existing.cfg.EndpointOverride
		}
		prevHandle = detachChannelRunnerLocked(existing)
	}
	m.mu.Unlock()

	stopChannelHandle(prevHandle)

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return ChannelStatus{}, errors.New("im manager is closed")
	}
	ch := m.channels[normalized.ID]
	if ch == nil {
		ch = &managedChannel{}
		m.channels[normalized.ID] = ch
	}
	ch.cfg = normalized
	ch.lastError = ""
	ch.state = StateDisabled
	if normalized.Enabled {
		m.startChannelLocked(ch)
	}
	status := m.statusSnapshotLocked(ch)
	m.mu.Unlock()
	status.HasCredentials = m.hasCredentials(status.Config)
	return status, nil
}

func (m *Manager) ToggleChannel(id string, enabled bool) (ChannelStatus, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ChannelStatus{}, errors.New("channel id is required")
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return ChannelStatus{}, errors.New("im manager is closed")
	}
	ch, ok := m.channels[cleanID]
	if !ok {
		m.mu.Unlock()
		return ChannelStatus{}, fmt.Errorf("im channel %q not found", cleanID)
	}
	prevHandle := detachChannelRunnerLocked(ch)
	m.mu.Unlock()

	stopChannelHandle(prevHandle)

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return ChannelStatus{}, errors.New("im manager is closed")
	}
	ch, ok = m.channels[cleanID]
	if !ok {
		m.mu.Unlock()
		return ChannelStatus{}, fmt.Errorf("im channel %q not found", cleanID)
	}
	ch.cfg.Enabled = enabled
	ch.cfg.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	ch.lastError = ""
	ch.state = StateDisabled
	if enabled {
		m.startChannelLocked(ch)
	}
	status := m.statusSnapshotLocked(ch)
	m.mu.Unlock()
	status.HasCredentials = m.hasCredentials(status.Config)
	return status, nil
}

func (m *Manager) DeleteChannel(id string) (bool, error) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return false, errors.New("channel id is required")
	}
	m.mu.Lock()
	ch, ok := m.channels[cleanID]
	if !ok {
		m.mu.Unlock()
		return false, nil
	}
	prevHandle := detachChannelRunnerLocked(ch)
	delete(m.channels, cleanID)
	m.mu.Unlock()

	stopChannelHandle(prevHandle)
	return true, nil
}

func (m *Manager) GetChannel(id string) (ChannelStatus, bool) {
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return ChannelStatus{}, false
	}
	m.mu.Lock()
	ch, ok := m.channels[cleanID]
	if !ok {
		m.mu.Unlock()
		return ChannelStatus{}, false
	}
	status := m.statusSnapshotLocked(ch)
	m.mu.Unlock()
	status.HasCredentials = m.hasCredentials(status.Config)
	return status, true
}

func (m *Manager) ListStatuses() []ChannelStatus {
	m.mu.Lock()
	out := make([]ChannelStatus, 0, len(m.channels))
	for _, ch := range m.channels {
		out = append(out, m.statusSnapshotLocked(ch))
	}
	m.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Config.ID < out[j].Config.ID })
	for i := range out {
		out[i].HasCredentials = m.hasCredentials(out[i].Config)
	}
	return out
}

func (m *Manager) ExportConfigs() []ChannelConfig {
	m.mu.Lock()
	out := make([]ChannelConfig, 0, len(m.channels))
	for _, ch := range m.channels {
		out = append(out, ch.cfg)
	}
	m.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (m *Manager) Reconcile() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	candidates := make([]ChannelConfig, 0, len(m.channels))
	for _, ch := range m.channels {
		if ch.cfg.Enabled && !ch.running {
			candidates = append(candidates, ch.cfg)
		}
	}
	m.mu.Unlock()

	for _, cfg := range candidates {
		if !m.hasCredentials(cfg) {
			continue
		}
		m.mu.Lock()
		ch, ok := m.channels[cfg.ID]
		if !m.closed && ok && ch.cfg.Enabled && !ch.running {
			m.startChannelLocked(ch)
		}
		m.mu.Unlock()
	}
}

func (m *Manager) NotifyApproval(ctx context.Context, req ApprovalNotifyInput) error {
	targets := m.connectedEnabledChannels()
	if len(targets) == 0 {
		return nil
	}
	hostLocale := m.resolveHostLocale()
	var firstErr error
	for _, cfg := range targets {
		if strings.TrimSpace(cfg.DefaultChatID) == "" {
			continue
		}
		creds, ok := m.resolveCredentials(cfg)
		if !ok {
			continue
		}
		locale := ResolveCardLocale(cfg.Locale, hostLocale)
		card := BuildLocalizedApprovalCard(cfg.Provider, locale, req.ApprovalID, req.Action, req.ImpactScope)
		if err := m.pushLocalizedCard(ctx, cfg, creds, cfg.DefaultChatID, card); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (m *Manager) SendTextReply(ctx context.Context, channelID, chatID, text string) error {
	status, ok := m.GetChannel(channelID)
	if !ok {
		return fmt.Errorf("im channel %q not found", channelID)
	}
	targetChat := fallbackStr(chatID, status.Config.DefaultChatID)
	if targetChat == "" {
		return errors.New("target chat id is required")
	}
	creds, hasCreds := m.resolveCredentials(status.Config)
	if !hasCreds {
		return errors.New("im channel credentials missing")
	}
	return m.pushTextReply(ctx, status.Config, creds, targetChat, text)
}

func (m *Manager) connectedEnabledChannels() []ChannelConfig {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]ChannelConfig, 0, len(m.channels))
	for _, ch := range m.channels {
		if ch.cfg.Enabled && ch.state == StateConnected {
			out = append(out, ch.cfg)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (m *Manager) normalizeChannelConfig(raw ChannelConfig, existingOverride string) (ChannelConfig, error) {
	provider, err := NormalizeProvider(raw.Provider)
	if err != nil {
		return ChannelConfig{}, err
	}
	id := strings.TrimSpace(raw.ID)
	if id == "" {
		id = fmt.Sprintf("im-%s-%d", provider, m.seq.Add(1))
	}
	if strings.ContainsAny(id, "\x00\r\n") {
		return ChannelConfig{}, errors.New("invalid channel id")
	}
	keyRef := strings.TrimSpace(raw.CredentialKeyRef)
	if keyRef == "" {
		keyRef = ChannelSecretKey(id)
	}
	updatedAt := strings.TrimSpace(raw.UpdatedAt)
	if updatedAt == "" {
		updatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	override := strings.TrimSpace(raw.EndpointOverride)
	if override == "" {
		override = existingOverride
	}
	return ChannelConfig{
		ID:                      id,
		Provider:                provider,
		DisplayName:             fallbackStr(raw.DisplayName, provider),
		AppID:                   strings.TrimSpace(raw.AppID),
		DefaultChatID:           strings.TrimSpace(raw.DefaultChatID),
		DefaultProjectID:        strings.TrimSpace(raw.DefaultProjectID),
		Locale:                  strings.TrimSpace(raw.Locale),
		Enabled:                 raw.Enabled,
		AllowNonRedlineApproval: raw.AllowNonRedlineApproval,
		CredentialKeyRef:        keyRef,
		EndpointOverride:        override,
		UpdatedAt:               updatedAt,
	}, nil
}

func (m *Manager) statusSnapshotLocked(ch *managedChannel) ChannelStatus {
	state := ch.state
	if state == "" {
		state = StateDisabled
	}
	return ChannelStatus{
		Config:          ch.cfg,
		ConnectionState: state,
		LastError:       ch.lastError,
	}
}

func (m *Manager) startChannelLocked(ch *managedChannel) {
	chCtx, cancel := context.WithCancel(m.ctx)
	done := make(chan struct{})
	ch.cancel = cancel
	ch.done = done
	ch.running = true
	ch.state = StateConnecting
	ch.lastError = ""
	cfg := ch.cfg
	m.wg.Add(1)
	go func() {
		defer cancel()
		m.runChannelLoop(chCtx, cfg, done)
	}()
}

func detachChannelRunnerLocked(ch *managedChannel) channelStopHandle {
	h := channelStopHandle{
		cancel: ch.cancel,
		conn:   ch.conn,
		done:   ch.done,
	}
	ch.cancel = nil
	ch.conn = nil
	ch.done = nil
	ch.running = false
	return h
}

func stopChannelHandle(h channelStopHandle) {
	if h.cancel != nil {
		h.cancel()
	}
	if h.conn != nil {
		if err := h.conn.Close(); err != nil {
			slog.Debug("im channel ws close error", "err", err)
		}
	}
	if h.done != nil {
		<-h.done
	}
}

func (m *Manager) runChannelLoop(ctx context.Context, cfg ChannelConfig, done chan struct{}) {
	defer close(done)
	defer m.wg.Done()
	defer m.markRunnerStopped(cfg.ID, done)

	for {
		if ctx.Err() != nil {
			return
		}
		creds, ok := m.resolveCredentials(cfg)
		if !ok {
			m.setChannelState(cfg.ID, StateError, "missing credentials")
			return
		}
		m.setChannelState(cfg.ID, StateConnecting, "")
		err := m.runSingleChannelSession(ctx, cfg, creds)
		if ctx.Err() != nil {
			return
		}
		if err != nil && !errors.Is(err, errIMReconnectRequested) {
			m.setChannelState(cfg.ID, StateError, err.Error())
		}
		if !m.waitReconnect(ctx) {
			return
		}
	}
}

func (m *Manager) runSingleChannelSession(ctx context.Context, cfg ChannelConfig, creds resolvedChannelCreds) error {
	wsURL, headers, err := m.negotiateEndpoint(ctx, cfg, creds)
	if err != nil {
		return err
	}
	conn, err := DialWS(ctx, wsURL, headers, m.cfg.WSDialConfig)
	if err != nil {
		return err
	}
	if !m.attachChannelConn(cfg.ID, ctx, conn) {
		if closeErr := conn.Close(); closeErr != nil {
			slog.Debug("im channel close aborted conn failed", "err", closeErr)
		}
		return ctx.Err()
	}
	defer m.detachAndCloseConn(cfg.ID, conn)
	m.setChannelState(cfg.ID, StateConnected, "")
	return m.serveWSFrames(ctx, cfg, creds, conn)
}

func (m *Manager) attachChannelConn(channelID string, ctx context.Context, conn *WSConn) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || ctx.Err() != nil {
		return false
	}
	ch, ok := m.channels[channelID]
	if !ok || !ch.cfg.Enabled {
		return false
	}
	ch.conn = conn
	return true
}

func (m *Manager) detachAndCloseConn(channelID string, conn *WSConn) {
	m.mu.Lock()
	if ch, ok := m.channels[channelID]; ok && ch.conn == conn {
		ch.conn = nil
	}
	m.mu.Unlock()
	if err := conn.Close(); err != nil {
		slog.Debug("im channel ws close error", "channelId", channelID, "err", err)
	}
}

func (m *Manager) markRunnerStopped(channelID string, done chan struct{}) {
	m.mu.Lock()
	if ch, ok := m.channels[channelID]; ok && ch.done == done {
		ch.running = false
		ch.cancel = nil
		ch.done = nil
	}
	m.mu.Unlock()
}

func (m *Manager) setChannelState(channelID, state, lastErr string) {
	changed := false
	m.mu.Lock()
	if ch, ok := m.channels[channelID]; ok {
		if ch.state != state || ch.lastError != lastErr {
			ch.state = state
			ch.lastError = lastErr
			changed = true
		}
	}
	m.mu.Unlock()
	if changed && m.cfg.OnStateChanged != nil {
		m.cfg.OnStateChanged()
	}
}

func (m *Manager) waitReconnect(ctx context.Context) bool {
	timer := time.NewTimer(m.cfg.ReconnectInterval)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (m *Manager) resolveHostLocale() string {
	if m.cfg.HostLocale == nil {
		return "en-US"
	}
	return fallbackStr(m.cfg.HostLocale(), "en-US")
}

func (m *Manager) hasCredentials(cfg ChannelConfig) bool {
	_, ok := m.resolveCredentials(cfg)
	return ok
}

func (m *Manager) resolveCredentials(cfg ChannelConfig) (resolvedChannelCreds, bool) {
	if m.cfg.LookupSecret == nil {
		return resolvedChannelCreds{}, false
	}
	keyRef := strings.TrimSpace(cfg.CredentialKeyRef)
	if keyRef == "" {
		keyRef = ChannelSecretKey(cfg.ID)
	}
	raw, ok := m.cfg.LookupSecret(keyRef)
	if !ok || strings.TrimSpace(raw) == "" {
		return resolvedChannelCreds{}, false
	}
	creds := parseChannelSecretValue(raw)
	if creds.BotToken == "" {
		if botTok, hasBot := m.cfg.LookupSecret(keyRef + ":bot_token"); hasBot {
			creds.BotToken = strings.TrimSpace(botTok)
		}
	}
	if creds.Primary == "" && creds.BotToken == "" {
		return resolvedChannelCreds{}, false
	}
	return creds, true
}

func parseChannelSecretValue(raw string) resolvedChannelCreds {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, "{") {
		return resolvedChannelCreds{Primary: trimmed}
	}
	var obj struct {
		AppSecret    string `json:"app_secret"`
		ClientSecret string `json:"client_secret"`
		AppToken     string `json:"app_token"`
		BotToken     string `json:"bot_token"`
		AccessToken  string `json:"access_token"`
		Secret       string `json:"secret"`
		Token        string `json:"token"`
	}
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil {
		return resolvedChannelCreds{Primary: trimmed}
	}
	primary := firstNonEmpty(obj.AppToken, obj.AppSecret, obj.ClientSecret, obj.Secret, obj.Token)
	botTok := firstNonEmpty(obj.BotToken, obj.AccessToken)
	return resolvedChannelCreds{
		Primary:  primary,
		BotToken: botTok,
	}
}

func (m *Manager) dispatchInbound(ctx context.Context, msg InboundMessage) (string, error) {
	if m.cfg.OnInboundMessage == nil {
		return "", nil
	}
	return m.cfg.OnInboundMessage(ctx, msg)
}

func (m *Manager) dispatchCardAction(ctx context.Context, ev CardActionEvent) error {
	if m.cfg.OnCardAction == nil {
		return nil
	}
	return m.cfg.OnCardAction(ctx, ev)
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
