package adapters

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/isolation"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

type EventKind string

const (
	EventTurnStarted         EventKind = "turn_started"
	EventTextDelta           EventKind = "text_delta"
	EventThinkingDelta       EventKind = "thinking_delta"
	EventToolCall            EventKind = "tool_call"
	EventToolDelta           EventKind = "tool_delta"
	EventToolCompleted       EventKind = "tool_completed"
	EventDiff                EventKind = "diff"
	EventPlanUpdated         EventKind = "plan_updated"
	EventSubagentUpdated     EventKind = "subagent_updated"
	EventApprovalNeeded      EventKind = "approval_needed"
	EventUserInputNeeded     EventKind = "user_input_needed"
	EventPlanProposed        EventKind = "plan_proposed"
	EventCapabilitiesChanged EventKind = "capabilities_changed"
	EventImageFallback       EventKind = "image_fallback"
	EventCompaction          EventKind = "compaction"
	EventUsageUpdated        EventKind = "usage_updated"
	EventTurnCompleted       EventKind = "turn_completed"
	EventError               EventKind = "error"
)

type AdapterTier string

const (
	TierStructured  AdapterTier = "structured"
	TierPTYFallback AdapterTier = "pty_fallback"
)

type PlanStepEvent struct {
	ID     string
	Title  string
	Status string
}

type SubagentEvent struct {
	ID              string
	ChildSessionID  string
	Role            string
	ToolID          string
	Model           string
	Status          string
	Summary         string
	Prompt          string
	Output          string
	StartedAtUnixMs int64
	DurationMs      int64
	InputTokens     int64
	OutputTokens    int64
	ToolCalls       []string
}

type ApprovalPrompt struct {
	CoordinatorDispatch bool
	RequestID           string
	Kind                string
	Target              string
	ImpactScope         string
}

type UserInputOption struct {
	Label       string
	Description string
}

type UserInputQuestion struct {
	ID          string
	Header      string
	Question    string
	AllowOther  bool
	MaskInput   bool
	MultiSelect bool
	Options     []UserInputOption
}

type UserInputPrompt struct {
	RequestID string
	Questions []UserInputQuestion
}

type CanonicalEvent struct {
	ToolAttachment   []byte
	Kind             EventKind
	SessionID        string
	RunID            string
	ToolID           string
	BlockID          string
	Phase            string
	ToolKind         string
	ToolStatus       string
	Command          string
	Cwd              string
	FilePath         string
	AddedLines       int32
	DeletedLines     int32
	ExitCode         int32
	HasExitCode      bool
	DurationMs       int64
	IsError          bool
	Text             string
	Title            string
	Model            string
	InputTokens      int64
	OutputTokens     int64
	CacheReadTokens  int64
	CacheWriteTokens int64
	ContextWindow    int64
	CostUSD          float64
	PlanObjective    string
	PlanSteps        []PlanStepEvent
	Subagent         *SubagentEvent
	Approval         *ApprovalPrompt
	UserInput        *UserInputPrompt
	ErrMsg           string
}

type TurnRequest struct {
	Thread             *ThreadReference
	SessionID          string
	RunID              string
	ToolID             string
	BinaryPath         string
	WorkDir            string
	Prompt             string
	ResumePrompt       string
	Model              string
	Effort             string
	CollaborationMode  string
	PermissionMode     string
	SystemPrompt       string
	WorkerIsolationKey string
	Prediction         PredictionMode
	MemoryPreferences  *MemoryPreferences
	GeneratedImageHome string
	ExtraArgs          []string
	Attachments        []string
	Images             []PromptImage
	PathOnlyImage      bool
	MCPServers         []isolation.MCPServerSpec
	ApprovalPolicy     string
	SandboxMode        string
	ReadOnly           bool
	Env                map[string]string
	EnvUnset           []string
	ExecSpecBase       sandbox.ExecSpec
	ScrubFunc          func(string) string
}

type PromptPrediction func(context.Context) (string, error)

type TurnResult struct {
	Predict          PromptPrediction
	Thread           *ThreadReference
	Text             string
	Model            string
	InputTokens      int64
	OutputTokens     int64
	CacheReadTokens  int64
	CacheWriteTokens int64
	ContextWindow    int64
	CostUSD          float64
	Tier             AdapterTier
}

type EventSink func(CanonicalEvent)

type StructuredAdapter interface {
	Capabilities() Capabilities
	SupportsTool(toolID string) bool
	RunTurn(ctx context.Context, req TurnRequest, sink EventSink) (TurnResult, error)
	Steer(sessionID, prompt string) error
	Interrupt(sessionID string) error
	RespondApproval(sessionID, requestID, decision string) error
	RespondUserInput(sessionID, requestID string, answers map[string][]string) error
	CompactThread(ctx context.Context, sessionID string) error
	HasThread(sessionID string) bool
	DropSession(sessionID string)
	Close() error
}

var (
	ErrMissingDriver         = errors.New("adapters: sandbox driver is required")
	ErrInvalidRequest        = errors.New("adapters: invalid turn request")
	ErrSteerNotSupported     = errors.New("adapters: steer not supported for active session")
	ErrApprovalNotSupported  = errors.New("adapters: approval not supported for active session")
	ErrUserInputNotSupported = errors.New("adapters: user input not supported for active session")
	ErrCompactNotSupported   = errors.New("adapters: thread compaction not supported for session")
	ErrSessionNotActive      = errors.New("adapters: session not active")
	ErrFallbackPTY           = errors.New("adapters: tool requires PTY fallback")
	ErrAdapterClosed         = errors.New("adapters: adapter closed")
	ErrRPCOverload           = errors.New("adapters: pending RPC queue limit reached")
)

type RateLimitError struct {
	Provider    string
	RetryAfter  time.Duration
	ResetAtUnix int64
	RawMessage  string
}

func (e *RateLimitError) Error() string {
	if e == nil {
		return ""
	}
	if msg := strings.TrimSpace(e.RawMessage); msg != "" {
		return msg
	}
	if p := strings.TrimSpace(e.Provider); p != "" {
		return p + " rate limit exceeded"
	}
	return "rate limit exceeded"
}

func IsRateLimitError(err error) (*RateLimitError, bool) {
	if err == nil {
		return nil, false
	}
	var rl *RateLimitError
	if errors.As(err, &rl) && rl != nil {
		return rl, true
	}
	return nil, false
}

var (
	rateLimit429RE      = regexp.MustCompile(`\b429\b`)
	retryAfterHeaderRE  = regexp.MustCompile(`(?i)retry[-_ ]?after\s*[:=]?\s*(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)?\b`)
	retryAfterPhraseRE  = regexp.MustCompile(`(?i)(?:retry\s+in|try\s+again\s+in|wait|resets?\s+in)\s+(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b`)
	resetAtUnixRE       = regexp.MustCompile(`(?i)resets?[_ ]?at\s*[:=]?\s*(\d{10})\b`)
	rateLimitIndicators = []string{
		"rate_limit",
		"rate limit",
		"rate-limit",
		"ratelimitexceeded",
		"usage limit",
		"usage_limit",
		"usagelimitexceeded",
		"hit your limit",
		"quota exceeded",
		"resource_exhausted",
		"overloaded_error",
		"too many requests",
	}
)

func ClassifyRateLimitText(provider, text string) *RateLimitError {
	raw := strings.TrimSpace(text)
	if raw == "" {
		return nil
	}
	if !matchesRateLimitText(strings.ToLower(raw)) {
		return nil
	}
	return &RateLimitError{
		Provider:    normalizeToolID(provider),
		RetryAfter:  parseRetryAfterDuration(raw),
		ResetAtUnix: parseResetAtUnix(raw),
		RawMessage:  raw,
	}
}

func matchesRateLimitText(lower string) bool {
	if rateLimit429RE.MatchString(lower) {
		return true
	}
	for _, needle := range rateLimitIndicators {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func parseRetryAfterDuration(raw string) time.Duration {
	if m := retryAfterHeaderRE.FindStringSubmatch(raw); len(m) >= 3 {
		return buildRetryDuration(m[1], m[2])
	}
	if m := retryAfterPhraseRE.FindStringSubmatch(raw); len(m) >= 3 {
		return buildRetryDuration(m[1], m[2])
	}
	return 0
}

func buildRetryDuration(numStr, unitStr string) time.Duration {
	n, err := strconv.Atoi(numStr)
	if err != nil || n <= 0 {
		return 0
	}
	return time.Duration(n) * parseDurationUnit(unitStr)
}

func parseDurationUnit(raw string) time.Duration {
	u := strings.ToLower(strings.TrimSpace(raw))
	if strings.HasPrefix(u, "h") {
		return time.Hour
	}
	if strings.HasPrefix(u, "m") {
		return time.Minute
	}
	return time.Second
}

func parseResetAtUnix(raw string) int64 {
	m := resetAtUnixRE.FindStringSubmatch(raw)
	if len(m) < 2 {
		return 0
	}
	ts, err := strconv.ParseInt(m[1], 10, 64)
	if err != nil || ts <= 0 {
		return 0
	}
	return ts
}

func classifyErrorWithContext(provider, displayMsg, extra string) error {
	probe := displayMsg
	if trimmed := strings.TrimSpace(extra); trimmed != "" {
		probe = trimmed + ": " + displayMsg
	}
	if rl := ClassifyRateLimitText(provider, probe); rl != nil {
		rl.RawMessage = strings.TrimSpace(displayMsg)
		return rl
	}
	return errors.New(displayMsg)
}

const (
	maxScanLineBytes   = 10 << 20
	defaultStderrCap   = 8192
	maxPendingRPCCalls = 256
)

type parsedTurnRequest struct {
	apps               MCPAppProvider
	imageProvider      ImageProvider
	readApp            appRead
	thread             *ThreadReference
	sessionID          string
	runID              string
	toolID             string
	binaryPath         string
	workDir            string
	prompt             string
	resumePrompt       string
	model              string
	effort             string
	collaborationMode  string
	permissionMode     string
	systemPrompt       string
	workerIsolationKey string
	prediction         PredictionMode
	memoryPreferences  *MemoryPreferences
	generatedImageHome string
	extraArgs          []string
	attachments        []string
	images             []PromptImage
	pathOnlyImage      bool
	mcpServers         []isolation.MCPServerSpec
	approvalPolicy     string
	sandboxMode        string
	readOnly           bool
	env                map[string]string
	envUnset           []string
	execSpecBase       sandbox.ExecSpec
	scrub              func(string) string
	sink               EventSink
}

func parseTurnRequest(req TurnRequest, sink EventSink) (parsedTurnRequest, error) {
	sessionID := strings.TrimSpace(req.SessionID)
	if sessionID == "" {
		return parsedTurnRequest{}, fmt.Errorf("%w: session id is required", ErrInvalidRequest)
	}
	toolID := normalizeToolID(req.ToolID)
	if toolID == "" {
		return parsedTurnRequest{}, fmt.Errorf("%w: tool id is required", ErrInvalidRequest)
	}
	binaryPath := strings.TrimSpace(req.BinaryPath)
	if binaryPath == "" {
		return parsedTurnRequest{}, fmt.Errorf("%w: binary path is required", ErrInvalidRequest)
	}
	if strings.TrimSpace(req.Prompt) == "" {
		return parsedTurnRequest{}, fmt.Errorf("%w: prompt is required", ErrInvalidRequest)
	}
	scrubFn := req.ScrubFunc
	if scrubFn == nil {
		scrubFn = identityScrub
	}
	safeSink := sink
	if safeSink == nil {
		safeSink = noopSink
	}
	collaboration := strings.TrimSpace(req.CollaborationMode)
	return parsedTurnRequest{
		sessionID:  sessionID,
		runID:      strings.TrimSpace(req.RunID),
		toolID:     toolID,
		binaryPath: binaryPath,
		workDir:    strings.TrimSpace(req.WorkDir),
		prompt:     req.Prompt, resumePrompt: req.ResumePrompt,
		thread:             req.Thread,
		model:              strings.TrimSpace(req.Model),
		effort:             strings.TrimSpace(req.Effort),
		collaborationMode:  collaboration,
		permissionMode:     strings.TrimSpace(req.PermissionMode),
		systemPrompt:       strings.TrimSpace(req.SystemPrompt),
		workerIsolationKey: strings.TrimSpace(req.WorkerIsolationKey),
		prediction:         req.Prediction.forTurn(collaboration),
		memoryPreferences:  req.MemoryPreferences,
		generatedImageHome: req.GeneratedImageHome,
		extraArgs:          append([]string(nil), req.ExtraArgs...),
		attachments:        append([]string(nil), req.Attachments...),
		pathOnlyImage:      req.PathOnlyImage,
		images:             req.Images,
		mcpServers:         cloneMCPServers(req.MCPServers),
		approvalPolicy:     strings.TrimSpace(req.ApprovalPolicy),
		sandboxMode:        strings.TrimSpace(req.SandboxMode),
		readOnly:           req.ReadOnly,
		env:                cloneEnvMap(req.Env),
		envUnset:           append([]string(nil), req.EnvUnset...),
		execSpecBase:       req.ExecSpecBase,
		scrub:              scrubFn,
		sink:               safeSink,
	}, nil
}

func normalizeToolID(toolID string) string {
	return strings.ToLower(strings.TrimSpace(toolID))
}

func identityScrub(s string) string {
	return s
}

func noopSink(CanonicalEvent) {}

func cloneEnvMap(src map[string]string) map[string]string {
	if len(src) == 0 {
		return nil
	}
	dst := make(map[string]string, len(src))
	maps.Copy(dst, src)
	return dst
}

func cloneMCPServers(src []isolation.MCPServerSpec) []isolation.MCPServerSpec {
	if len(src) == 0 {
		return nil
	}
	out := make([]isolation.MCPServerSpec, len(src))
	for i, srv := range src {
		out[i] = isolation.MCPServerSpec{
			Name:    srv.Name,
			Command: srv.Command,
			Args:    append([]string(nil), srv.Args...),
			Env:     cloneEnvMap(srv.Env),
			EnvVars: append([]string(nil), srv.EnvVars...),
		}
	}
	return out
}

func (r *parsedTurnRequest) execSpec(args []string) sandbox.ExecSpec {
	spec := r.execSpecBase
	spec.SessionID = r.sessionID
	spec.WorkDir = r.workDir
	spec.Binary = r.binaryPath
	spec.Args = append([]string(nil), args...)
	mergedEnv := make(map[string]string, len(r.execSpecBase.Env)+len(r.env))
	maps.Copy(mergedEnv, r.execSpecBase.Env)
	maps.Copy(mergedEnv, r.env)
	spec.Env = mergedEnv
	if len(r.execSpecBase.EnvUnset) > 0 || len(r.envUnset) > 0 {
		unset := make([]string, 0, len(r.execSpecBase.EnvUnset)+len(r.envUnset))
		unset = append(unset, r.execSpecBase.EnvUnset...)
		unset = append(unset, r.envUnset...)
		spec.EnvUnset = unset
	}
	if len(r.execSpecBase.Grants) > 0 {
		spec.Grants = append([]sandbox.PathGrant(nil), r.execSpecBase.Grants...)
	}
	return spec
}

func (r *parsedTurnRequest) baseEvent(kind EventKind) CanonicalEvent {
	return CanonicalEvent{
		Kind:      kind,
		SessionID: r.sessionID,
		RunID:     r.runID,
		ToolID:    r.toolID,
	}
}

func newLineScanner(r io.Reader) *bufio.Scanner {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), maxScanLineBytes)
	return sc
}

func closeQuietly(c io.Closer, label string) {
	if c == nil {
		return
	}
	err := c.Close()
	if err == nil || errors.Is(err, io.EOF) || errors.Is(err, os.ErrClosed) {
		return
	}
	slog.Debug("adapter close resource failed", "resource", label, "err", err)
}

func runCleanup(prepared *sandbox.PreparedCmd) {
	if prepared == nil || prepared.Cleanup == nil {
		return
	}
	prepared.Cleanup()
}

type cappedRing struct {
	mu    sync.Mutex
	lines []string
	size  int
	limit int
}

func newCappedRing(limit int) *cappedRing {
	if limit <= 0 {
		limit = defaultStderrCap
	}
	return &cappedRing{limit: limit}
}

func (r *cappedRing) appendLine(line string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = append(r.lines, line)
	r.size += len(line) + 1
	for r.size > r.limit && len(r.lines) > 1 {
		r.size -= len(r.lines[0]) + 1
		r.lines = r.lines[1:]
	}
}

func (r *cappedRing) text() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return strings.TrimSpace(strings.Join(r.lines, "\n"))
}

func (r *cappedRing) snapshotLines() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]string, len(r.lines))
	copy(out, r.lines)
	return out
}

func drainStderr(r io.Reader, getScrub func() func(string) string, ring *cappedRing) {
	sc := newLineScanner(r)
	for sc.Scan() {
		raw := sc.Text()
		scrub := getScrub()
		clean := scrub(raw)
		if strings.TrimSpace(clean) == "" {
			continue
		}
		ring.appendLine(clean)
		slog.Debug("adapter stderr", "line", clean)
	}
	if err := sc.Err(); err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, os.ErrClosed) {
		slog.Debug("adapter stderr scan stopped", "err", err)
	}
}

type jsonRPCEnvelope struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *jsonRPCError   `json:"error,omitempty"`
}

type jsonRPCError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *jsonRPCError) Error() string {
	if e == nil {
		return ""
	}
	return fmt.Sprintf("jsonrpc error %d: %s", e.Code, e.Message)
}

type jsonRPCRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      int64  `json:"id"`
	Method  string `json:"method"`
	Params  any    `json:"params,omitempty"`
}

type jsonRPCNotification struct {
	JSONRPC string `json:"jsonrpc"`
	Method  string `json:"method"`
	Params  any    `json:"params,omitempty"`
}

type jsonRPCResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *jsonRPCError   `json:"error,omitempty"`
}

type rpcReply struct {
	result json.RawMessage
	err    error
}

func normalizeRPCID(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return ""
	}
	var asString string
	if err := json.Unmarshal(trimmed, &asString); err == nil {
		return asString
	}
	var asInt int64
	if err := json.Unmarshal(trimmed, &asInt); err == nil {
		return strconv.FormatInt(asInt, 10)
	}
	return string(trimmed)
}

func writeJSONLine(w io.Writer, mu *sync.Mutex, payload any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	mu.Lock()
	defer mu.Unlock()
	_, err = w.Write(raw)
	return err
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func firstNonEmptyRaw(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

type queuedEntry[T any] struct {
	val      T
	terminal bool
}

type boundedQueue[T any] struct {
	mu       sync.Mutex
	items    []queuedEntry[T]
	capacity int
	closed   bool
	closeErr error
	notify   chan struct{}
	closedCh chan struct{}
	closeRun sync.Once
}

func newBoundedQueue[T any](capacity int) *boundedQueue[T] {
	if capacity <= 0 {
		capacity = 256
	}
	return &boundedQueue[T]{
		capacity: capacity,
		notify:   make(chan struct{}, 1),
		closedCh: make(chan struct{}),
	}
}

func (q *boundedQueue[T]) push(val T, terminal bool) bool {
	q.mu.Lock()
	if q.closed {
		q.mu.Unlock()
		return false
	}
	dropped := false
	if len(q.items) >= q.capacity {
		q.evictOneLocked()
		dropped = true
	}
	q.items = append(q.items, queuedEntry[T]{val: val, terminal: terminal})
	q.mu.Unlock()
	select {
	case q.notify <- struct{}{}:
	default:
	}
	return dropped
}

func (q *boundedQueue[T]) evictOneLocked() {
	evictIdx := 0
	for idx, entry := range q.items {
		if !entry.terminal {
			evictIdx = idx
			break
		}
	}
	copy(q.items[evictIdx:], q.items[evictIdx+1:])
	var zero queuedEntry[T]
	q.items[len(q.items)-1] = zero
	q.items = q.items[:len(q.items)-1]
}

func (q *boundedQueue[T]) pop(ctx context.Context) (T, bool, error) {
	var zero T
	for {
		q.mu.Lock()
		if len(q.items) > 0 {
			item := q.items[0].val
			var blank queuedEntry[T]
			copy(q.items, q.items[1:])
			q.items[len(q.items)-1] = blank
			q.items = q.items[:len(q.items)-1]
			q.mu.Unlock()
			return item, true, nil
		}
		if q.closed {
			err := q.closeErr
			q.mu.Unlock()
			return zero, false, err
		}
		q.mu.Unlock()

		select {
		case <-q.notify:
		case <-q.closedCh:
		case <-ctx.Done():
			return zero, false, ctx.Err()
		}
	}
}

func (q *boundedQueue[T]) closeWithErr(err error) {
	q.mu.Lock()
	q.closed = true
	if q.closeErr == nil {
		q.closeErr = err
	}
	q.mu.Unlock()
	q.closeRun.Do(func() {
		close(q.closedCh)
	})
}
