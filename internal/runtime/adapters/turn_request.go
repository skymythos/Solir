package adapters

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

type parsedTurnRequest struct {
	hostWorkspace      string
	coordinatorDir     string
	apps               MCPAppProvider
	imageProvider      ImageProvider
	readApp            appRead
	thread             *ThreadReference
	codex              *codexModelSession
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
	workerScopeDir     string
	ephemeralWorker    bool
	prediction         PredictionMode
	memoryPreferences  *MemoryPreferences
	generatedImageHome string
	extraArgs          []string
	attachments        []string
	images             []PromptImage
	pathOnlyImage      bool
	mcpServers         []mcpwire.Server
	approvalPolicy     string
	sandboxMode        string
	readOnly           bool
	env                map[string]string
	envUnset           []string
	execSpecBase       agentio.Spec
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
		workerScopeDir:     strings.TrimSpace(req.WorkerScopeDir),
		ephemeralWorker:    req.EphemeralWorker,
		prediction:         req.Prediction.forTurn(collaboration),
		memoryPreferences:  req.MemoryPreferences,
		generatedImageHome: req.GeneratedImageHome,
		extraArgs:          append([]string(nil), req.ExtraArgs...),
		attachments:        append([]string(nil), req.Attachments...),
		pathOnlyImage:      req.PathOnlyImage,
		images:             req.Images,
		mcpServers:         mcpwire.Clone(req.MCPServers),
		approvalPolicy:     strings.TrimSpace(req.ApprovalPolicy),
		sandboxMode:        strings.TrimSpace(req.SandboxMode),
		hostWorkspace:      req.hostWorkspace,
		coordinatorDir:     req.coordinatorDir,
		readOnly:           req.ReadOnly,
		env:                cloneEnvMap(req.Env),
		envUnset:           append([]string(nil), req.EnvUnset...),
		execSpecBase:       req.ExecSpecBase,
		scrub:              scrubFn,
		sink:               safeSink,
	}, nil
}

func (p *parsedTurnRequest) scrubOptions(options []UserInputOption) []UserInputOption {
	safe := make([]UserInputOption, len(options))
	for i, opt := range options {
		safe[i] = UserInputOption{Label: p.scrub(opt.Label), Description: p.scrub(opt.Description)}
	}
	return safe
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
	return maps.Clone(src)
}

func (r *parsedTurnRequest) poolScopeDir() string {
	return firstNonEmpty(r.workerScopeDir, r.workDir)
}

func (r *parsedTurnRequest) execSpec(args []string) agentio.Spec {
	spec := r.execSpecBase
	spec.SessionID = firstNonEmpty(r.execSpecBase.SessionID, r.sessionID)
	spec.WorkDir = r.poolScopeDir()
	spec.Binary = r.binaryPath
	spec.Args = append([]string(nil), args...)
	mergedEnv := make(map[string]string, len(r.execSpecBase.Env)+len(r.env))
	maps.Copy(mergedEnv, r.execSpecBase.Env)
	maps.Copy(mergedEnv, r.env)
	spec.Env = mergedEnv
	spec.EnvUnset = slices.Concat(r.execSpecBase.EnvUnset, r.envUnset)
	spec.Grants = slices.Clone(r.execSpecBase.Grants)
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

type ThreadReference struct {
	ThreadID string
	TurnID   string
	Account  string
	Fork     bool
}

func (p *parsedTurnRequest) threadAccount() string {
	if p.thread == nil {
		return ""
	}
	return p.thread.Account
}

func (p *parsedTurnRequest) resumeID() string {
	r := p.thread
	if r == nil || r.Fork || r.Account == "" || r.TurnID == "" {
		return ""
	}
	return r.ThreadID
}

func (p *parsedTurnRequest) completedThread(id, turn string) *ThreadReference {
	if p.threadAccount() == "" || id == "" || turn == "" {
		return nil
	}
	return &ThreadReference{ThreadID: id, TurnID: turn, Account: p.threadAccount()}
}
