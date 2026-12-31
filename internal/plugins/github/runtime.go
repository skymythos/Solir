package github

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

const (
	githubPollNow = "poll_now"
	SyncMerged    = "sync_merged"
	activeWatch   = "auto_fix"
	passiveWatch  = "notify_and_draft"
)

const (
	PluginID            = "solir.github"
	KeychainRefPAT      = "solir.plugin.github.pat"
	defaultPollInterval = 90 * time.Second
	minPollInterval     = 15 * time.Second
)

type PRWatchEvent struct {
	NoticeID          string   `json:"noticeId"`
	SessionID         string   `json:"sessionId"`
	Ref               PRRef    `json:"ref"`
	PreviousSignature string   `json:"previousSignature,omitempty"`
	CurrentStatus     PRStatus `json:"currentStatus"`
	Mode              string   `json:"mode"`
}

type RuntimeConfig struct {
	BridgeIndex         *bridgeindex.Store
	Client              *Client
	ResolveCLIToken     func(ctx context.Context, host string) (string, bool)
	OnSessionPRsChanged func(sessionID string, prURLs []string)
	ObserveThread       func(sessionID string) ThreadObserver
	OnPRWatchEvent      func(ev PRWatchEvent) error
	RepairEnabled       func(sessionID, url, head string) bool
	OnRepairCandidate   func(context.Context, RepairCandidate) error
	OnPRMerged          func(sessionID string, ref PRRef, baseBranch string)
	OnStatusChanged     func()
}

type Runtime struct {
	cfg    RuntimeConfig
	client *Client

	mu               sync.RWMutex
	config           map[string]string
	getSecret        func(string) (string, bool)
	accountLabel     string
	lastConnUnixMs   int64
	lastError        string
	lastState        clefpb.PluginConnectionState
	mergedDispatched map[string]bool
	repairEpoch      uint64

	pollGate   chan struct{}
	refresh    chan struct{}
	loopMu     sync.Mutex
	loopCancel context.CancelFunc
	loopWG     sync.WaitGroup
}

func NewRuntime(cfg RuntimeConfig) *Runtime {
	client := cfg.Client
	if client == nil {
		client = NewClient()
	}
	return &Runtime{
		cfg:              cfg,
		pollGate:         make(chan struct{}, 1),
		refresh:          make(chan struct{}, 1),
		client:           client,
		config:           make(map[string]string),
		getSecret:        func(string) (string, bool) { return "", false },
		lastState:        clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED,
		mergedDispatched: make(map[string]bool),
	}
}

func (r *Runtime) ID() string {
	return PluginID
}

func (r *Runtime) Start(ctx context.Context, cfg map[string]string, getSecret func(string) (string, bool)) error {
	r.applyConfig(cfg, getSecret)
	r.startWatchLoop(ctx)
	return nil
}

func (r *Runtime) Stop() error {
	r.stopWatchLoop()
	return nil
}

func (r *Runtime) Reconfigure(ctx context.Context, cfg map[string]string, getSecret func(string) (string, bool)) error {
	r.stopWatchLoop()
	r.applyConfig(cfg, getSecret)
	r.startWatchLoop(ctx)
	return nil
}

func (r *Runtime) applyConfig(cfg map[string]string, getSecret func(string) (string, bool)) {
	r.mu.Lock()
	if r.config["pr_watch_mode"] != cfg["pr_watch_mode"] || r.config["default_host"] != cfg["default_host"] {
		r.repairEpoch++
	}
	r.config = maps.Clone(cfg)
	if getSecret != nil {
		r.getSecret = getSecret
	}
	r.mu.Unlock()
}

func (r *Runtime) startWatchLoop(parent context.Context) {
	if r.defaultWatchMode() == "off" {
		return
	}
	if parent == nil {
		parent = context.Background()
	}
	interval := r.pollInterval()
	r.loopMu.Lock()
	defer r.loopMu.Unlock()
	if r.loopCancel != nil {
		return
	}
	loopCtx, cancel := context.WithCancel(parent)
	r.loopCancel = cancel
	r.loopWG.Add(1)
	r.refreshWatches()
	go r.watchLoop(loopCtx, interval)
}

func (r *Runtime) stopWatchLoop() {
	r.loopMu.Lock()
	cancel := r.loopCancel
	r.loopCancel = nil
	r.loopMu.Unlock()
	if cancel != nil {
		cancel()
	}
	r.mu.Lock()
	r.repairEpoch++
	r.mu.Unlock()
	r.loopWG.Wait()
}

func (r *Runtime) refreshWatches() {
	select {
	case r.refresh <- struct{}{}:
	default:
	}
}

func (r *Runtime) watchLoop(ctx context.Context, interval time.Duration) {
	defer r.loopWG.Done()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		purpose := observeOnly
		select {
		case <-ctx.Done():
			return
		case <-r.refresh:
		case <-ticker.C:
			purpose = scheduledRefresh
		}
		if updated, err := r.pollWatches(ctx, purpose); err != nil && ctx.Err() == nil {
			slog.Debug("GitHub PR refresh incomplete", "updated", updated)
		}
	}
}

func (r *Runtime) TestConnection(ctx context.Context, cfg map[string]string, getSecret func(string) (string, bool)) (*clefpb.PluginTestConnectionResponse, error) {
	r.applyConfig(cfg, getSecret)
	host := r.defaultHost()
	tok, err := r.requireToken(ctx, host)
	if err != nil {
		r.recordConnectionState(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED, "", err.Error())
		return &clefpb.PluginTestConnectionResponse{
			PluginId: PluginID,
			Ok:       false,
			State:    clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED,
			Message:  err.Error(),
		}, nil
	}
	viewer, err := r.client.Viewer(ctx, host, tok)
	if err != nil {
		state := classifyAuthOrError(err)
		r.recordConnectionState(state, "", err.Error())
		return &clefpb.PluginTestConnectionResponse{
			PluginId: PluginID,
			Ok:       false,
			State:    state,
			Message:  err.Error(),
		}, nil
	}
	label := viewer.Login
	if host != "github.com" {
		label = viewer.Login + "@" + host
	}
	r.recordConnectionState(clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED, label, "")
	return &clefpb.PluginTestConnectionResponse{
		PluginId:     PluginID,
		Ok:           true,
		State:        clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED,
		AccountLabel: label,
		Message:      "Authenticated as " + label,
	}, nil
}

func (r *Runtime) Status(cfg map[string]string, getSecret func(string) (string, bool)) *clefpb.PluginRuntimeStatus {
	r.applyConfig(cfg, getSecret)
	host := r.defaultHost()
	hasToken := r.hasAnyToken(context.Background(), host)

	r.mu.RLock()
	state := r.lastState
	label := r.accountLabel
	lastConn := r.lastConnUnixMs
	lastErr := r.lastError
	r.mu.RUnlock()

	if !hasToken {
		state = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED
		lastErr = ""
	} else if state == clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_UNCONFIGURED {
		state = clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED
	}
	return &clefpb.PluginRuntimeStatus{
		State:               state,
		AccountLabel:        label,
		LastConnectedUnixMs: lastConn,
		LastError:           lastErr,
	}
}

func (r *Runtime) HandleAction(ctx context.Context, panelID, action, _ string) (*clefpb.PluginActionResponse, error) {
	action = strings.TrimSpace(action)
	switch action {
	case githubPollNow, SyncMerged:
		purpose := observeOnly
		if action == SyncMerged {
			purpose = explicitSync
		}
		changed, err := r.pollWatches(ctx, purpose)
		if err != nil {
			return &clefpb.PluginActionResponse{
				PluginId: PluginID,
				Ok:       false,
				Message:  err.Error(),
			}, nil
		}
		return &clefpb.PluginActionResponse{
			PluginId:   PluginID,
			Ok:         true,
			Message:    fmt.Sprintf("Polled GitHub PRs (%d updated)", changed),
			ResultJson: fmt.Sprintf(`{"panel":%q,"updated":%d}`, panelID, changed),
		}, nil
	default:
		return nil, fmt.Errorf("unsupported github panel action %q", action)
	}
}

func (r *Runtime) maybeEmitPRMerged(sessionID string, ref PRRef, st PRStatus) {
	mergedKey := sessionID + "|" + ref.URL
	r.mu.Lock()
	already := r.mergedDispatched[mergedKey]
	if !already {
		r.mergedDispatched[mergedKey] = true
	}
	r.mu.Unlock()
	if !already {
		r.cfg.OnPRMerged(sessionID, ref, st.BaseRef)
	}
}

func (r *Runtime) notifySessionPRsChanged(sessionID string, refs []bridgeindex.PRSessionRef) {
	if r.cfg.OnSessionPRsChanged == nil {
		return
	}
	urls := make([]string, 0, len(refs))
	for _, ref := range refs {
		urls = append(urls, ref.PRURL)
	}
	r.cfg.OnSessionPRsChanged(sessionID, urls)
}

func (r *Runtime) recordConnectionState(state clefpb.PluginConnectionState, label, errMsg string) {
	r.mu.Lock()
	r.lastState = state
	if label != "" {
		r.accountLabel = label
	}
	r.lastError = errMsg
	if state == clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_CONNECTED {
		r.lastConnUnixMs = time.Now().UTC().UnixMilli()
	}
	r.mu.Unlock()
	if r.cfg.OnStatusChanged != nil {
		r.cfg.OnStatusChanged()
	}
}

func (r *Runtime) requireToken(ctx context.Context, host string) (string, error) {
	cleanHost := NormalizeHost(host)
	if cleanHost != r.defaultHost() {
		return "", errors.New("GitHub credentials are restricted to the configured host")
	}
	r.mu.RLock()
	getSecret := r.getSecret
	r.mu.RUnlock()
	if getSecret != nil {
		if tok, ok := getSecret(KeychainRefPAT + "." + cleanHost); ok && strings.TrimSpace(tok) != "" {
			return strings.TrimSpace(tok), nil
		}
		if tok, ok := getSecret(KeychainRefPAT); ok && strings.TrimSpace(tok) != "" {
			return strings.TrimSpace(tok), nil
		}
	}
	if r.cfg.ResolveCLIToken != nil {
		if tok, ok := r.cfg.ResolveCLIToken(ctx, cleanHost); ok && strings.TrimSpace(tok) != "" {
			return strings.TrimSpace(tok), nil
		}
	}
	return "", errors.New("GitHub PAT is not configured in OS Keychain and no authorized gh CLI session was found")
}

func (r *Runtime) hasAnyToken(ctx context.Context, host string) bool {
	_, err := r.requireToken(ctx, host)
	return err == nil
}

func (r *Runtime) defaultHost() string {
	r.mu.RLock()
	host := r.config["default_host"]
	r.mu.RUnlock()
	return NormalizeHost(host)
}

func (r *Runtime) resolveHost(explicit string) string {
	if strings.TrimSpace(explicit) != "" {
		return NormalizeHost(explicit)
	}
	return r.defaultHost()
}

func (r *Runtime) defaultWatchMode() string {
	r.mu.RLock()
	mode := r.config["pr_watch_mode"]
	r.mu.RUnlock()
	return normalizeWatchMode(mode, passiveWatch)
}

func (r *Runtime) autoSyncMerged() bool {
	r.mu.RLock()
	val := strings.TrimSpace(strings.ToLower(r.config["auto_sync_merged"]))
	r.mu.RUnlock()
	return val == "true"
}

func (r *Runtime) pollInterval() time.Duration {
	r.mu.RLock()
	raw := strings.TrimSpace(r.config["poll_interval_sec"])
	r.mu.RUnlock()
	secs, err := strconv.Atoi(raw)
	if err != nil || secs <= 0 {
		return defaultPollInterval
	}
	d := time.Duration(secs) * time.Second
	if d < minPollInterval {
		return minPollInterval
	}
	return d
}

func normalizeWatchMode(raw, fallback string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case passiveWatch, activeWatch, "off":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return fallback
	}
}

func classifyAuthOrError(err error) clefpb.PluginConnectionState {
	msg := err.Error()
	if strings.Contains(msg, "HTTP 401") || strings.Contains(msg, "HTTP 403") {
		return clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_AUTH_ERROR
	}
	return clefpb.PluginConnectionState_PLUGIN_CONNECTION_STATE_ERROR
}

const prMergeSyncCooldown = 10 * time.Second

type MergeSyncLimiter struct {
	mu       sync.Mutex
	lastSync map[string]time.Time
}

func (l *MergeSyncLimiter) Allow(projectDir string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.lastSync == nil {
		l.lastSync = make(map[string]time.Time)
	}
	now := time.Now()
	if prev, ok := l.lastSync[projectDir]; ok && now.Sub(prev) < prMergeSyncCooldown {
		return false
	}
	l.lastSync[projectDir] = now
	return true
}
