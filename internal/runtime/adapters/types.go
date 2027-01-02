package adapters

import (
	"context"
	"errors"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

const (
	toolStatusInProgress = "in_progress"
	toolStatusRunning    = "running"
	toolStatusCompleted  = "completed"
	toolStatusFailed     = "failed"
)

type CapabilityMode uint8

const (
	Unsupported CapabilityMode = iota
	Native
	Fallback
	Unavailable
)

type SessionOptions struct {
	Models, EffortLevels        []string
	CurrentModel, CurrentEffort string
	ModelOptions                []RuntimeModelOption
}

type RuntimeModelOption struct {
	Model         string
	DisplayName   string
	EffortLevels  []string
	DefaultEffort string
}

type Capabilities struct {
	Options              *SessionOptions
	Streaming            CapabilityMode
	ToolEvents           CapabilityMode
	Interrupt            CapabilityMode
	Steer                CapabilityMode
	Approval             CapabilityMode
	UserInput            CapabilityMode
	Plan                 CapabilityMode
	ImageInput           CapabilityMode
	LocalImageInput      CapabilityMode
	Compact              CapabilityMode
	Resume               CapabilityMode
	PersistentThreads    CapabilityMode
	ImageGeneration      CapabilityMode
	InteractiveApps      CapabilityMode
	Memory               CapabilityMode
	BackgroundProcesses  CapabilityMode
	PromptPrediction     CapabilityMode
	NegotiatesImageInput bool
}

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
	CoordinatorProject string
	VerifiedPath       string
	VerifiedCommand    bool
	RequestID          string
	Kind               string
	Target             string
	ImpactScope        string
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
	hostWorkspace      string
	coordinatorDir     string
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
	WorkerScopeDir     string
	EphemeralWorker    bool
	Prediction         PredictionMode
	MemoryPreferences  *MemoryPreferences
	GeneratedImageHome string
	ExtraArgs          []string
	Attachments        []string
	Images             []PromptImage
	PathOnlyImage      bool
	MCPServers         []mcpwire.Server
	ApprovalPolicy     string
	SandboxMode        string
	ReadOnly           bool
	Env                map[string]string
	EnvUnset           []string
	ExecSpecBase       agentio.Spec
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
	ErrSessionConfiguration  = errors.New("session configuration failed")
	ErrSteerNotSupported     = errors.New("adapters: steer not supported for active session")
	ErrApprovalNotSupported  = errors.New("adapters: approval not supported for active session")
	ErrUserInputNotSupported = errors.New("adapters: user input not supported for active session")
	ErrCompactNotSupported   = errors.New("adapters: thread compaction not supported for session")
	ErrSessionNotActive      = errors.New("adapters: session not active")
	ErrFallbackPTY           = errors.New("adapters: tool requires PTY fallback")
	ErrAdapterClosed         = errors.New("adapters: adapter closed")
	ErrRPCOverload           = agentio.ErrRPCOverload
)

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
