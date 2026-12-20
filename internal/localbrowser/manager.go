package localbrowser

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const maxTraceEntries = 100

// ErrAgentControlDisabled is returned when the agent calls the browser tool while manual takeover is active.
var ErrAgentControlDisabled = errors.New("browser is currently under manual control; enable Agent control in the browser panel and retry")

type persistedConfig struct {
	Mode         string `json:"mode"`
	AgentControl bool   `json:"agentControl"`
}

type embeddedResult struct {
	Result ActionResult
	Err    error
}

// Manager coordinates embedded WKWebView commands, daily Chrome attach CDP, and isolated Chrome CDP.
type Manager struct {
	skybotHome string
	userHome   string
	goos       string
	env        func(string) string

	mu              sync.Mutex
	mode            string
	agentControl    bool
	cmd             *exec.Cmd
	done            chan error
	execCDP         func(ctx context.Context, wsEndpoint string, activateOnNavigate bool, in validatedActionInput) (ActionResult, error)
	subscribers     map[chan BrowserEvent]struct{}
	pending         map[string]chan embeddedResult
	tabs            []TabInfo
	trace           []TraceEntry
	latestShot      []byte
	latestShotAt    *time.Time
	attachUserData  string
	isolatedProfDir string
	seq             atomic.Uint64
	closed          atomic.Bool
}

// NewManager creates a dual/tri-mode local browser manager rooted at skybotHome.
func NewManager(skybotHome, userHome string) *Manager {
	if userHome == "" {
		userHome, _ = os.UserHomeDir()
	}
	m := &Manager{
		skybotHome:      skybotHome,
		userHome:        userHome,
		goos:            runtime.GOOS,
		env:             os.Getenv,
		mode:            ModeEmbedded,
		subscribers:     make(map[chan BrowserEvent]struct{}),
		pending:         make(map[string]chan embeddedResult),
		isolatedProfDir: filepath.Join(skybotHome, "browser-profile"),
	}
	m.execCDP = executeCDPActionWithOptions
	m.loadConfigLocked()
	return m
}

func (m *Manager) configPath() string {
	if m.skybotHome == "" {
		return ""
	}
	return filepath.Join(m.skybotHome, "browser-config.json")
}

func (m *Manager) loadConfigLocked() {
	p := m.configPath()
	if p == "" {
		return
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return
	}
	var cfg persistedConfig
	if json.Unmarshal(raw, &cfg) == nil {
		m.mode = NormalizeMode(cfg.Mode)
		m.agentControl = cfg.AgentControl
	}
}

func (m *Manager) saveConfigLocked() {
	p := m.configPath()
	if p == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	raw, err := json.MarshalIndent(persistedConfig{
		Mode:         m.mode,
		AgentControl: m.agentControl,
	}, "", "  ")
	if err != nil {
		return
	}
	tmp := p + ".tmp"
	if os.WriteFile(tmp, raw, 0o600) == nil {
		_ = os.Rename(tmp, p)
	}
}

// Subscribe registers an SSE subscriber for browser commands, trace updates, and status changes.
func (m *Manager) Subscribe() chan BrowserEvent {
	ch := make(chan BrowserEvent, 64)
	m.mu.Lock()
	m.subscribers[ch] = struct{}{}
	m.mu.Unlock()
	m.broadcastStatus()
	return ch
}

// Unsubscribe removes and closes an SSE subscriber channel.
func (m *Manager) Unsubscribe(ch chan BrowserEvent) {
	m.mu.Lock()
	if _, ok := m.subscribers[ch]; ok {
		delete(m.subscribers, ch)
		close(ch)
	}
	m.mu.Unlock()
	m.broadcastStatus()
}

func (m *Manager) broadcast(ev BrowserEvent) {
	m.mu.Lock()
	subs := make([]chan BrowserEvent, 0, len(m.subscribers))
	for ch := range m.subscribers {
		subs = append(subs, ch)
	}
	m.mu.Unlock()
	for _, ch := range subs {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (m *Manager) broadcastStatus() {
	st := m.Status(context.Background())
	m.broadcast(BrowserEvent{Type: "browser_status", Status: &st})
}

// UpdateConfig updates the browser mode and/or agentControl flag.
func (m *Manager) UpdateConfig(mode *string, agentControl *bool) Status {
	var stopIsolated bool
	m.mu.Lock()
	if mode != nil {
		next := NormalizeMode(*mode)
		if m.mode == ModeIsolated && next != ModeIsolated {
			stopIsolated = true
		}
		m.mode = next
	}
	if agentControl != nil {
		m.agentControl = *agentControl
	}
	m.saveConfigLocked()
	m.mu.Unlock()

	if stopIsolated {
		m.stopIsolatedProcess()
	}
	st := m.Status(context.Background())
	m.broadcast(BrowserEvent{Type: "browser_status", Status: &st})
	return st
}

// SetAgentControl sets the agentControl toggle explicitly.
func (m *Manager) SetAgentControl(enabled bool) Status {
	return m.UpdateConfig(nil, &enabled)
}

// Status returns a live snapshot of browser mode, Chrome availability, tabs, and recent trace.
func (m *Manager) Status(ctx context.Context) Status {
	_ = ctx
	snap := m.snapshotLockedFields()
	chromePath, chromeErr := FindBrowserExecutable(m.goos, m.env)
	_, attachErr := ReadDevToolsActivePort(snap.attachDir)
	isolatedRunning := snap.isolatedRunning
	if !isolatedRunning && snap.isoDir != "" {
		if _, isoErr := ReadDevToolsActivePort(snap.isoDir); isoErr == nil {
			isolatedRunning = true
		}
	}
	return Status{
		Mode:               snap.mode,
		AgentControl:       snap.agentControl,
		EmbeddedConnected:  snap.embeddedConn,
		AttachAvailable:    attachErr == nil,
		IsolatedRunning:    isolatedRunning,
		ChromeFound:        chromeErr == nil,
		ChromePath:         chromePath,
		Tabs:               snap.tabs,
		LatestScreenshotAt: snap.shotAt,
		Trace:              snap.trace,
		SetupHint:          buildBrowserSetupHint(snap.mode, attachErr, chromeErr),
	}
}

type statusSnapshot struct {
	mode            string
	agentControl    bool
	embeddedConn    bool
	isolatedRunning bool
	tabs            []TabInfo
	trace           []TraceEntry
	shotAt          *time.Time
	attachDir       string
	isoDir          string
}

func (m *Manager) snapshotLockedFields() statusSnapshot {
	m.mu.Lock()
	defer m.mu.Unlock()
	tabs := append([]TabInfo(nil), m.tabs...)
	if tabs == nil {
		tabs = []TabInfo{}
	}
	trace := append([]TraceEntry(nil), m.trace...)
	if trace == nil {
		trace = []TraceEntry{}
	}
	var shotAt *time.Time
	if m.latestShotAt != nil {
		t := *m.latestShotAt
		shotAt = &t
	}
	attachDir := m.attachUserData
	if attachDir == "" {
		attachDir = DefaultBrowserUserDataDir(m.goos, m.userHome, m.env)
	}
	return statusSnapshot{
		mode:            m.mode,
		agentControl:    m.agentControl,
		embeddedConn:    len(m.subscribers) > 0,
		isolatedRunning: m.cmd != nil && m.cmd.Process != nil,
		tabs:            tabs,
		trace:           trace,
		shotAt:          shotAt,
		attachDir:       attachDir,
		isoDir:          m.isolatedProfDir,
	}
}

func buildBrowserSetupHint(mode string, attachErr, chromeErr error) string {
	switch {
	case mode == ModeAttach && attachErr != nil:
		return "Open chrome://inspect/#remote-debugging in Chrome and enable local remote debugging, or switch to Embedded Browser or Isolated Browser."
	case mode == ModeIsolated && chromeErr != nil:
		return chromeErr.Error()
	default:
		return ""
	}
}

// LatestScreenshot returns the most recently captured PNG bytes and timestamp.
func (m *Manager) LatestScreenshot() ([]byte, *time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.latestShot) == 0 {
		return nil, nil
	}
	cp := append([]byte(nil), m.latestShot...)
	var ts *time.Time
	if m.latestShotAt != nil {
		t := *m.latestShotAt
		ts = &t
	}
	return cp, ts
}

// ClearTrace clears the browser action trace history.
func (m *Manager) ClearTrace() Status {
	m.mu.Lock()
	m.trace = nil
	m.mu.Unlock()
	st := m.Status(context.Background())
	m.broadcast(BrowserEvent{Type: "browser_status", Status: &st})
	return st
}

// ExecuteAuthorized runs a browser action on behalf of an Agent turn (enforces agentControl == true).
func (m *Manager) ExecuteAuthorized(ctx context.Context, projectID string, in ActionInput) (ActionResult, error) {
	m.mu.Lock()
	allowed := m.agentControl
	m.mu.Unlock()
	if !allowed {
		m.recordTrace(projectID, "", in, ActionResult{}, ErrAgentControlDisabled)
		return ActionResult{}, ErrAgentControlDisabled
	}
	return m.execute(ctx, projectID, in)
}

// ExecuteManual runs a browser action initiated directly by the user in the desktop UI.
func (m *Manager) ExecuteManual(ctx context.Context, projectID string, in ActionInput) (ActionResult, error) {
	return m.execute(ctx, projectID, in)
}

func (m *Manager) execute(ctx context.Context, projectID string, in ActionInput) (ActionResult, error) {
	if m.closed.Load() {
		return ActionResult{}, errors.New("browser manager is closed")
	}
	parsed, err := parseActionInput(in)
	if err != nil {
		return ActionResult{}, err
	}
	m.mu.Lock()
	mode := m.mode
	m.mu.Unlock()

	res, err := m.dispatchByMode(ctx, mode, projectID, parsed)
	if err == nil {
		res = m.cacheActionResult(parsed, res)
	}
	m.recordTrace(projectID, mode, parsed.raw, res, err)
	return res, err
}

func (m *Manager) dispatchByMode(ctx context.Context, mode, projectID string, in validatedActionInput) (ActionResult, error) {
	switch mode {
	case ModeEmbedded:
		return m.executeEmbedded(ctx, projectID, in)
	case ModeAttach, ModeIsolated:
		cdpInput := in
		if cdpInput.raw.Action != "tabs" {
			cdpInput.raw.Screenshot = true
		}
		wsEndpoint, err := m.ensureCDPEndpoint(ctx, mode)
		if err != nil {
			return ActionResult{}, err
		}
		return m.execCDP(ctx, wsEndpoint, mode != ModeAttach, cdpInput)
	default:
		return ActionResult{}, fmt.Errorf("unsupported browser mode %q", mode)
	}
}

func (m *Manager) cacheActionResult(in validatedActionInput, res ActionResult) ActionResult {
	if res.Screenshot != "" {
		if rawPNG, dErr := base64.StdEncoding.DecodeString(res.Screenshot); dErr == nil && len(rawPNG) > 0 {
			now := time.Now().UTC()
			m.mu.Lock()
			m.latestShot = rawPNG
			m.latestShotAt = &now
			m.mu.Unlock()
		}
	}
	if res.Action == "tabs" && res.Tabs != nil {
		m.mu.Lock()
		m.tabs = append([]TabInfo(nil), res.Tabs...)
		m.mu.Unlock()
	}
	if in.raw.Action != "screenshot" && !in.raw.Screenshot {
		res.Screenshot = ""
		res.MIMEType = ""
	}
	return res
}

func (m *Manager) executeEmbedded(ctx context.Context, projectID string, in validatedActionInput) (ActionResult, error) {
	m.mu.Lock()
	hasSub := len(m.subscribers) > 0
	m.mu.Unlock()
	if !hasSub {
		return ActionResult{}, errors.New("embedded browser view is not ready; open the right-side Browser panel in Solir first")
	}

	cmdID := fmt.Sprintf("bcmd-%d-%d", time.Now().UnixMilli(), m.seq.Add(1))
	waitCh := make(chan embeddedResult, 1)
	m.mu.Lock()
	m.pending[cmdID] = waitCh
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		delete(m.pending, cmdID)
		m.mu.Unlock()
	}()

	env := CommandEnvelope{
		ID:        cmdID,
		ProjectID: projectID,
		Input:     in.raw,
		CreatedAt: time.Now().UTC(),
	}
	m.broadcast(BrowserEvent{Type: "browser_command", Command: &env})

	execCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	select {
	case out := <-waitCh:
		if out.Err != nil {
			return ActionResult{}, out.Err
		}
		return out.Result, nil
	case <-execCtx.Done():
		return ActionResult{}, fmt.Errorf("embedded browser action timed out or was canceled (%s): %w", in.raw.Action, execCtx.Err())
	}
}

// SubmitEmbeddedResult resolves a pending embedded browser command sent to the desktop client.
func (m *Manager) SubmitEmbeddedResult(cmdID string, res ActionResult, errMsg string) error {
	m.mu.Lock()
	ch, ok := m.pending[cmdID]
	if ok {
		delete(m.pending, cmdID)
	}
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("unknown or expired browser command %q", cmdID)
	}
	var outErr error
	if msg := strings.TrimSpace(errMsg); msg != "" {
		outErr = errors.New(msg)
	} else if msg := strings.TrimSpace(res.Error); msg != "" {
		outErr = errors.New(msg)
	}
	ch <- embeddedResult{Result: res, Err: outErr}
	return nil
}

func (m *Manager) ensureCDPEndpoint(ctx context.Context, mode string) (string, error) {
	if mode == ModeAttach {
		m.mu.Lock()
		attachDir := m.attachUserData
		m.mu.Unlock()
		if attachDir == "" {
			attachDir = DefaultBrowserUserDataDir(m.goos, m.userHome, m.env)
		}
		wsURL, err := ReadDevToolsActivePort(attachDir)
		if err != nil {
			return "", errors.New("no Chrome remote debugging port detected; enable it at chrome://inspect/#remote-debugging or switch to Embedded Browser or Isolated Browser")
		}
		return wsURL, nil
	}

	m.mu.Lock()
	profDir := m.isolatedProfDir
	m.mu.Unlock()
	if wsURL, err := ReadDevToolsActivePort(profDir); err == nil {
		return wsURL, nil
	}
	return m.startIsolatedBrowser(ctx, profDir)
}

func (m *Manager) startIsolatedBrowser(ctx context.Context, profileDir string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if wsURL, err := ReadDevToolsActivePort(profileDir); err == nil {
		return wsURL, nil
	}
	exe, err := FindBrowserExecutable(m.goos, m.env)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(profileDir, 0o700); err != nil {
		return "", err
	}
	_ = os.Remove(filepath.Join(profileDir, "DevToolsActivePort"))

	cmd := exec.Command(exe,
		"--user-data-dir="+profileDir,
		"--remote-debugging-port=0",
		"--no-first-run",
		"--no-default-browser-check",
		"about:blank",
	)
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		return "", err
	}
	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
		close(done)
	}()
	m.cmd = cmd
	m.done = done
	return waitDevToolsEndpoint(ctx, profileDir, done)
}

func waitDevToolsEndpoint(ctx context.Context, profileDir string, done <-chan error) (string, error) {
	waitCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	ticker := time.NewTicker(80 * time.Millisecond)
	defer ticker.Stop()

	for {
		if wsURL, err := ReadDevToolsActivePort(profileDir); err == nil {
			return wsURL, nil
		}
		select {
		case exitErr := <-done:
			return "", errors.Join(errors.New("isolated local browser exited unexpectedly"), exitErr)
		case <-waitCtx.Done():
			return "", waitCtx.Err()
		case <-ticker.C:
		}
	}
}

func (m *Manager) stopIsolatedProcess() {
	m.mu.Lock()
	cmd := m.cmd
	done := m.done
	m.cmd = nil
	m.done = nil
	m.mu.Unlock()

	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	if done != nil {
		timer := time.NewTimer(2 * time.Second)
		defer timer.Stop()
		select {
		case exitErr := <-done:
			_ = exitErr
		case <-timer.C:
		}
	}
}

// Close shuts down any managed isolated browser process and closes SSE subscribers.
func (m *Manager) Close() error {
	m.closed.Store(true)
	m.stopIsolatedProcess()
	m.mu.Lock()
	for ch := range m.subscribers {
		delete(m.subscribers, ch)
		close(ch)
	}
	for id, ch := range m.pending {
		delete(m.pending, id)
		ch <- embeddedResult{Err: errors.New("browser manager closed")}
	}
	m.mu.Unlock()
	return nil
}

func (m *Manager) recordTrace(projectID, mode string, in ActionInput, res ActionResult, err error) {
	m.mu.Lock()
	if mode == "" {
		mode = m.mode
	}
	entry := TraceEntry{
		ID:        fmt.Sprintf("bt-%d-%d", time.Now().UnixMilli(), m.seq.Add(1)),
		Timestamp: time.Now().UTC(),
		Mode:      mode,
		ProjectID: projectID,
		Action:    in.Action,
		Summary:   summarizeBrowserAction(in, res, err),
		URL:       res.URL,
		Title:     res.Title,
		IsError:   err != nil,
	}
	if err != nil {
		entry.Error = err.Error()
	}
	m.trace = append(m.trace, entry)
	if len(m.trace) > maxTraceEntries {
		m.trace = append([]TraceEntry(nil), m.trace[len(m.trace)-maxTraceEntries:]...)
	}
	m.mu.Unlock()

	m.broadcast(BrowserEvent{Type: "browser_trace", Trace: &entry})
	m.broadcastStatus()
}

func summarizeBrowserAction(in ActionInput, res ActionResult, err error) string {
	detail := formatBrowserActionDetail(in, res)
	if err != nil {
		return detail + " [failed]"
	}
	return detail
}

func formatBrowserActionDetail(in ActionInput, res ActionResult) string {
	switch in.Action {
	case "navigate":
		return "goto " + in.URL
	case "click":
		return formatClickDetail(in)
	case "type":
		return fmt.Sprintf("type %q", in.Text)
	case "key":
		return "key " + in.Key
	case "scroll":
		return fmt.Sprintf("scroll (%.0f, %.0f)", in.DeltaX, in.DeltaY)
	case "tabs":
		return fmt.Sprintf("tabs (%d)", len(res.Tabs))
	case "observe":
		return "observe " + res.SnapshotID
	case "screenshot":
		return "screenshot"
	default:
		return in.Action
	}
}

func formatClickDetail(in ActionInput) string {
	switch {
	case in.Ref != "":
		return "click " + in.Ref
	case in.Selector != "":
		return "click " + in.Selector
	case in.Name != "":
		return "click \"" + in.Name + "\""
	case in.X != nil && in.Y != nil:
		return fmt.Sprintf("click (%.0f, %.0f)", *in.X, *in.Y)
	default:
		return "click"
	}
}
