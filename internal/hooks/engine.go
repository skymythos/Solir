package hooks

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type exitCoder interface {
	ExitCode() int
}

type cachedProjectHooks struct {
	configPath string
	hooks      []HookDefinition
}

type Engine struct {
	solirHome      string
	ledger         *auth.TrustLedger
	driver         sandbox.Driver
	layout         *sandbox.SandboxLayout
	userHome       string
	managedHooks   []HookDefinition
	defaultTimeout time.Duration
	maxTimeout     time.Duration
	maxOutputBytes int

	mu    sync.RWMutex
	cache map[string]cachedProjectHooks
}

func NewEngine(cfg EngineConfig) *Engine {
	driver := cfg.Driver
	if driver == nil {
		driver = sandbox.NewDefaultDriver()
	}
	defaultTimeout := cfg.DefaultTimeout
	if defaultTimeout <= 0 {
		defaultTimeout = DefaultTimeout
	}
	maxTimeout := cfg.MaxTimeout
	if maxTimeout <= 0 {
		maxTimeout = MaxTimeout
	}
	if defaultTimeout > maxTimeout {
		defaultTimeout = maxTimeout
	}
	maxOut := cfg.MaxOutputBytes
	if maxOut <= 0 {
		maxOut = DefaultMaxOutputBytes
	}
	return &Engine{
		solirHome:      strings.TrimSpace(cfg.SolirHome),
		ledger:         cfg.Ledger,
		driver:         driver,
		layout:         cfg.Layout,
		userHome:       strings.TrimSpace(cfg.UserHome),
		managedHooks:   normalizeManagedHooks(cfg.ManagedHooks),
		defaultTimeout: defaultTimeout,
		maxTimeout:     maxTimeout,
		maxOutputBytes: maxOut,
		cache:          make(map[string]cachedProjectHooks),
	}
}

func (e *Engine) ListHooks(projectID, projectDir string) ([]*clefpb.HookEntry, string, error) {
	set, err := e.getOrLoadProjectSet(projectID, projectDir)
	if err != nil {
		return nil, set.configPath, err
	}
	return e.buildProtoEntries(set.hooks), set.configPath, nil
}

func (e *Engine) Reload(projectID, projectDir string) ([]*clefpb.HookEntry, string, error) {
	set, err := e.reloadProjectSet(projectID, projectDir)
	if err != nil {
		return nil, set.configPath, err
	}
	return e.buildProtoEntries(set.hooks), set.configPath, nil
}

func (e *Engine) TestHook(
	ctx context.Context,
	projectID, projectDir, hookID, sampleInputJSON string,
) (*clefpb.HooksTestResponse, error) {
	cleanID := strings.TrimSpace(hookID)
	if cleanID == "" {
		return nil, errors.New("hook_id is required")
	}
	set, err := e.reloadProjectSet(projectID, projectDir)
	if err != nil {
		return nil, err
	}
	def, found := findHookByID(set.hooks, cleanID)
	if !found {
		return nil, fmt.Errorf("hook %q not found", cleanID)
	}
	if !e.isExecutionAllowed(def) {
		return blockedHookResponse(def.ID), nil
	}
	return e.executeHook(ctx, projectID, projectDir, def, "", sampleInputJSON)
}

func (e *Engine) Dispatch(
	ctx context.Context,
	projectID, projectDir string,
	event clefpb.HookEventKind,
	matchTarget string,
	payloadJSON string,
) ([]*clefpb.HooksTestResponse, error) {
	if HookEventKindName(event) == "" {
		return nil, fmt.Errorf("unsupported hook event kind %d", event)
	}
	set, err := e.getOrLoadProjectSet(projectID, projectDir)
	if err != nil {
		return nil, err
	}
	results := make([]*clefpb.HooksTestResponse, 0)
	for _, def := range set.hooks {
		if !def.Enabled || def.Event != event || !matchesHookTarget(def.Matcher, matchTarget) {
			continue
		}
		if !e.isExecutionAllowed(def) {
			results = append(results, blockedHookResponse(def.ID))
			continue
		}
		res, execErr := e.executeHook(ctx, projectID, projectDir, def, matchTarget, payloadJSON)
		if res != nil {
			results = append(results, res)
		}
		if execErr != nil {
			return results, execErr
		}
	}
	return results, nil
}

func (e *Engine) getOrLoadProjectSet(projectID, projectDir string) (cachedProjectHooks, error) {
	key := projectCacheKey(projectID, projectDir)
	e.mu.RLock()
	cached, ok := e.cache[key]
	e.mu.RUnlock()
	if ok {
		return cloneCachedSet(cached), nil
	}
	return e.reloadProjectSet(projectID, projectDir)
}

func (e *Engine) reloadProjectSet(projectID, projectDir string) (cachedProjectHooks, error) {
	set, err := e.loadProjectSet(projectID, projectDir)
	if err != nil {
		return set, err
	}
	key := projectCacheKey(projectID, projectDir)
	e.mu.Lock()
	e.cache[key] = cloneCachedSet(set)
	e.mu.Unlock()
	return set, nil
}

func (e *Engine) loadProjectSet(projectID, projectDir string) (cachedProjectHooks, error) {
	projectHooks, configPath, err := LoadProjectHooks(projectID, projectDir)
	if err != nil {
		return cachedProjectHooks{configPath: configPath}, err
	}
	importedHooks, err := LoadImportedHooks(e.solirHome, projectID)
	if err != nil {
		return cachedProjectHooks{configPath: configPath}, err
	}
	managed := filterHooksByProject(e.managedHooks, projectID)
	combined := mergeHookSets(managed, projectHooks, importedHooks)
	return cachedProjectHooks{
		configPath: configPath,
		hooks:      combined,
	}, nil
}

func (e *Engine) buildProtoEntries(defs []HookDefinition) []*clefpb.HookEntry {
	out := make([]*clefpb.HookEntry, 0, len(defs))
	for _, def := range defs {
		status := e.evaluateTrust(def)
		out = append(out, toProtoHookEntry(def, status))
	}
	return out
}

func (e *Engine) evaluateTrust(def HookDefinition) clefpb.HookTrustStatus {
	if def.Managed {
		return clefpb.HookTrustStatus_HOOK_TRUST_STATUS_MANAGED
	}
	if e.ledger == nil {
		return clefpb.HookTrustStatus_HOOK_TRUST_STATUS_UNTRUSTED
	}
	eval := e.ledger.Evaluate(def.ID, auth.TrustKindLifecycleHook, def.SourcePath, def.ContentSHA256, nil)
	switch eval.Status {
	case auth.TrustStatusTrusted:
		return clefpb.HookTrustStatus_HOOK_TRUST_STATUS_TRUSTED
	case auth.TrustStatusModified:
		return clefpb.HookTrustStatus_HOOK_TRUST_STATUS_MODIFIED
	case auth.TrustStatusRevoked, auth.TrustStatusUntrusted:
		return clefpb.HookTrustStatus_HOOK_TRUST_STATUS_UNTRUSTED
	default:
		return clefpb.HookTrustStatus_HOOK_TRUST_STATUS_UNTRUSTED
	}
}

func (e *Engine) isExecutionAllowed(def HookDefinition) bool {
	status := e.evaluateTrust(def)
	return status == clefpb.HookTrustStatus_HOOK_TRUST_STATUS_MANAGED ||
		status == clefpb.HookTrustStatus_HOOK_TRUST_STATUS_TRUSTED
}

func (e *Engine) resolveTimeout(timeoutMs int32) time.Duration {
	if timeoutMs <= 0 {
		return e.defaultTimeout
	}
	d := time.Duration(timeoutMs) * time.Millisecond
	if d > e.maxTimeout {
		return e.maxTimeout
	}
	return d
}

func (e *Engine) resolveLayout() (*sandbox.SandboxLayout, func(), error) {
	if e.layout != nil {
		return e.layout, nil, nil
	}
	if e.solirHome != "" {
		layout, err := sandbox.NewLayout(filepath.Join(e.solirHome, "sandbox"))
		if err != nil {
			return nil, nil, err
		}
		return layout, nil, nil
	}
	tmpDir, err := os.MkdirTemp("", "solir-hooks-sbx-*")
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() {
		if rmErr := os.RemoveAll(tmpDir); rmErr != nil {
			slog.Debug("hook sandbox cleanup failed", "path", tmpDir, "err", rmErr)
		}
	}
	layout, err := sandbox.NewLayout(tmpDir)
	if err != nil {
		cleanup()
		return nil, nil, err
	}
	return layout, cleanup, nil
}

func (e *Engine) executeHook(
	ctx context.Context,
	projectID, projectDir string,
	def HookDefinition,
	matchTarget, payloadJSON string,
) (*clefpb.HooksTestResponse, error) {
	layout, cleanupLayout, err := e.resolveLayout()
	if err != nil {
		return nil, err
	}
	if cleanupLayout != nil {
		defer cleanupLayout()
	}
	runCtx, cancel := context.WithTimeout(ctx, e.resolveTimeout(def.TimeoutMs))
	defer cancel()

	spec := buildHookExecSpec(def, projectID, projectDir, matchTarget, layout, e.userHome)
	start := time.Now()
	prepared, err := e.driver.Prepare(runCtx, spec)
	if err != nil {
		return nil, err
	}
	if prepared.Cleanup != nil {
		defer prepared.Cleanup()
	}

	stdoutBuf := &limitedBuffer{max: e.maxOutputBytes}
	stderrBuf := &limitedBuffer{max: e.maxOutputBytes}
	if payloadJSON != "" {
		prepared.Cmd.Stdin = strings.NewReader(payloadJSON)
	}
	prepared.Cmd.Stdout = stdoutBuf
	prepared.Cmd.Stderr = stderrBuf

	runErr := prepared.Cmd.Run()
	durationMs := time.Since(start).Milliseconds()
	return buildHookTestResponse(def.ID, runCtx, runErr, stdoutBuf.String(), stderrBuf.String(), durationMs)
}

func buildHookExecSpec(
	def HookDefinition,
	projectID, projectDir, matchTarget string,
	layout *sandbox.SandboxLayout,
	userHome string,
) sandbox.ExecSpec {
	workDir := strings.TrimSpace(projectDir)
	env := map[string]string{
		"SOLIR_HOOK_ID":    def.ID,
		"SOLIR_HOOK_EVENT": HookEventKindName(def.Event),
	}
	if cleanProj := strings.TrimSpace(projectID); cleanProj != "" {
		env["SOLIR_PROJECT_ID"] = cleanProj
	}
	if cleanMatch := strings.TrimSpace(matchTarget); cleanMatch != "" {
		env["SOLIR_HOOK_MATCH_TARGET"] = cleanMatch
	}
	var grants []sandbox.PathGrant
	if workDir != "" {
		grants = []sandbox.PathGrant{{
			Path:   workDir,
			Scope:  sandbox.ScopeOnce,
			Access: sandbox.AccessReadWrite,
		}}
	}
	return sandbox.ExecSpec{
		SessionID: sanitizeSessionSegment("hook-" + def.ID),
		ProfileID: "default",
		WorkDir:   workDir,
		Binary:    def.Command,
		Args:      slices.Clone(def.Args),
		Env:       env,
		Layout:    layout,
		UserHome:  userHome,
		Grants:    grants,
	}
}

func buildHookTestResponse(
	hookID string,
	runCtx context.Context,
	runErr error,
	stdoutStr, stderrStr string,
	durationMs int64,
) (*clefpb.HooksTestResponse, error) {
	resp := &clefpb.HooksTestResponse{
		HookId:           hookID,
		Executed:         true,
		BlockedUntrusted: false,
		ExitCode:         0,
		Stdout:           stdoutStr,
		Stderr:           stderrStr,
		DurationMs:       durationMs,
	}
	if runErr == nil {
		return resp, nil
	}
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		resp.ExitCode = -1
		if strings.TrimSpace(resp.Stderr) == "" {
			resp.Stderr = "hook timed out"
		}
		return resp, nil
	}
	var exitErr exitCoder
	if errors.As(runErr, &exitErr) {
		resp.ExitCode = clampInt32(exitErr.ExitCode())
		return resp, nil
	}
	resp.ExitCode = -1
	resp.Executed = false
	if strings.TrimSpace(resp.Stderr) == "" {
		resp.Stderr = runErr.Error()
	}
	return resp, runErr
}

func blockedHookResponse(hookID string) *clefpb.HooksTestResponse {
	return &clefpb.HooksTestResponse{
		HookId:           hookID,
		Executed:         false,
		BlockedUntrusted: true,
		ExitCode:         -1,
		Stderr:           BlockedUntrustedStderr,
	}
}

func normalizeManagedHooks(raw []HookDefinition) []HookDefinition {
	out := make([]HookDefinition, 0, len(raw))
	for _, h := range raw {
		cleanID := strings.TrimSpace(h.ID)
		cleanCmd := strings.TrimSpace(h.Command)
		if cleanID == "" || cleanCmd == "" || HookEventKindName(h.Event) == "" {
			continue
		}
		def := cloneHookDefinition(h)
		def.ID = cleanID
		def.Command = cleanCmd
		def.Matcher = strings.TrimSpace(def.Matcher)
		def.ProjectID = strings.TrimSpace(def.ProjectID)
		if strings.TrimSpace(def.Name) == "" {
			def.Name = cleanID
		}
		if strings.TrimSpace(def.SourcePath) == "" {
			def.SourcePath = ManagedSourcePath
		}
		def.Managed = true
		def.ContentSHA256 = ComputeHookContentSHA256(def.Event, def.Command, def.Args, def.Matcher)
		out = append(out, def)
	}
	return out
}

func mergeHookSets(groups ...[]HookDefinition) []HookDefinition {
	seen := make(map[string]struct{})
	var merged []HookDefinition
	for _, group := range groups {
		for _, def := range group {
			if _, exists := seen[def.ID]; exists {
				continue
			}
			seen[def.ID] = struct{}{}
			merged = append(merged, cloneHookDefinition(def))
		}
	}
	return merged
}

func findHookByID(defs []HookDefinition, id string) (HookDefinition, bool) {
	for _, def := range defs {
		if def.ID == id {
			return cloneHookDefinition(def), true
		}
	}
	return HookDefinition{}, false
}

func matchesHookTarget(matcher, target string) bool {
	pattern := strings.TrimSpace(matcher)
	if pattern == "" || pattern == "*" {
		return true
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return pattern == target
	}
	return re.MatchString(target)
}

func projectCacheKey(projectID, projectDir string) string {
	cleanDir := strings.TrimSpace(projectDir)
	if cleanDir != "" {
		cleanDir = filepath.Clean(cleanDir)
	}
	return strings.TrimSpace(projectID) + "\x00" + cleanDir
}

func cloneCachedSet(set cachedProjectHooks) cachedProjectHooks {
	cloned := make([]HookDefinition, len(set.hooks))
	for i, def := range set.hooks {
		cloned[i] = cloneHookDefinition(def)
	}
	return cachedProjectHooks{
		configPath: set.configPath,
		hooks:      cloned,
	}
}

func sanitizeSessionSegment(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		isAlphaNum := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
		if isAlphaNum || r == '-' || r == '_' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	if b.Len() == 0 {
		return "hook"
	}
	return b.String()
}

func clampInt32(v int) int32 {
	if v > math.MaxInt32 {
		return math.MaxInt32
	}
	if v < math.MinInt32 {
		return math.MinInt32
	}
	return int32(v)
}

type limitedBuffer struct {
	max int
	buf bytes.Buffer
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	total := len(p)
	remaining := b.max - b.buf.Len()
	if remaining <= 0 {
		return total, nil
	}
	if len(p) > remaining {
		p = p[:remaining]
	}
	if _, err := b.buf.Write(p); err != nil {
		return 0, err
	}
	return total, nil
}

func (b *limitedBuffer) String() string {
	return b.buf.String()
}
