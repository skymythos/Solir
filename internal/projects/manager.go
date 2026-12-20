package projects

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/computeruse"
	"github.com/SkyMythos-ai/skybot/internal/localbrowser"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
)

var (
	// ErrPiUnavailable indicates no Node/Pi binary could be resolved on the host or inside the app bundle.
	ErrPiUnavailable = errors.New("pi runtime unavailable")
	// ErrPiModelUnconfigured indicates Pi is installed, but no provider API key or auth profile is configured.
	ErrPiModelUnconfigured = errors.New("pi model credentials unconfigured")
)

type projectRuntime struct {
	id                 string
	name               string
	dir                string
	startMu            sync.Mutex
	knowledgeMu        sync.Mutex
	mu                 sync.Mutex
	threads            []*ExecThread
	mainMessages       []MainMessage
	activeAssistantID  string
	threadCancels      map[string]context.CancelFunc
	piClient           *piruntime.Client
	bridge             *piruntime.Bridge
	piSessionID        string
	piModel            string
	piVersion          string
	piRunning          bool
	coordinatorCLI     string
	cliSessions        map[string]string
	coordinatorRunning bool
	mainCancel         context.CancelFunc
	followUpQueue      []validatedMainInput
	subscribers        map[chan StreamEvent]struct{}
}

// Manager coordinates Project main sessions (local Agent CLI or Pi), Git worktree execution threads, memory, and SSE streams.
type Manager struct {
	skybotHome                 string
	userHome                   string
	envProvider                func() map[string]string
	personalMemoryProvider     func() string
	defaultCoordinatorProvider func() string
	projectDirProvider         func(string) string
	browserMgr                 *localbrowser.Manager
	computerUseMgr             *computeruse.Manager

	mu       sync.Mutex
	projects map[string]*projectRuntime
	seq      atomic.Uint64
	closed   atomic.Bool
}

// SetPersonalMemoryProvider registers a callback returning active personal memory context to inject into prompts.
func (m *Manager) SetPersonalMemoryProvider(fn func() string) {
	m.mu.Lock()
	m.personalMemoryProvider = fn
	m.mu.Unlock()
}

// SetDefaultCoordinatorProvider registers a callback returning the global default coordinator CLI preference ("auto" by default).
func (m *Manager) SetDefaultCoordinatorProvider(fn func() string) {
	m.mu.Lock()
	m.defaultCoordinatorProvider = fn
	m.mu.Unlock()
}

// SetProjectDirProvider registers a callback resolving a project's persisted local directory by projectID.
func (m *Manager) SetProjectDirProvider(fn func(string) string) {
	m.mu.Lock()
	m.projectDirProvider = fn
	m.mu.Unlock()
}

// SetBrowserManager attaches the shared dual-mode local browser manager to Coordinator tools.
func (m *Manager) SetBrowserManager(b *localbrowser.Manager) {
	m.mu.Lock()
	m.browserMgr = b
	m.mu.Unlock()
}

// SetComputerUseManager attaches the host-backed embedded cua-driver manager to Coordinator tools.
func (m *Manager) SetComputerUseManager(cm *computeruse.Manager) {
	m.mu.Lock()
	m.computerUseMgr = cm
	m.mu.Unlock()
}

// NewManager creates a Project orchestration Manager rooted at skybotHome.
func NewManager(skybotHome, userHome string, envProvider func() map[string]string) *Manager {
	if userHome == "" {
		userHome, _ = os.UserHomeDir()
	}
	if envProvider == nil {
		envProvider = func() map[string]string { return nil }
	}
	return &Manager{
		skybotHome:  skybotHome,
		userHome:    userHome,
		envProvider: envProvider,
		projects:    make(map[string]*projectRuntime),
	}
}

// State returns the persisted threads, main-session history, memory, AGENTS.md, and live Pi status for projectID.
func (m *Manager) State(projectID string) ProjectState {
	rt := m.getOrCreateProject(projectID, "", "")
	st := m.snapshotProjectState(rt, projectID)
	m.populatePersistedProjectMeta(projectID, &st)
	return st
}

func (m *Manager) snapshotProjectState(rt *projectRuntime, projectID string) ProjectState {
	rt.mu.Lock()
	defer rt.mu.Unlock()

	threads := make([]ExecThread, 0, len(rt.threads))
	for _, th := range rt.threads {
		copyTh := cloneThread(*th)
		if copyTh.BoardColumn == "" {
			copyTh.BoardColumn = ComputeBoardColumn(copyTh.Status, copyTh.ReviewState)
		}
		threads = append(threads, copyTh)
	}
	msgs := make([]MainMessage, 0, len(rt.mainMessages))
	for _, msg := range rt.mainMessages {
		msgs = append(msgs, cloneMainMessage(msg))
	}
	running := rt.piRunning || rt.coordinatorRunning
	coordCLI := rt.coordinatorCLI
	coordSessID := rt.piSessionID
	if coordCLI != "" && coordCLI != "pi" {
		coordSessID = rt.cliSessions[coordCLI]
	}

	return ProjectState{
		ProjectID:               projectID,
		ProjectDir:              rt.dir,
		CoordinatorCLI:          coordCLI,
		CoordinatorRunning:      running,
		CoordinatorSessionID:    coordSessID,
		CoordinatorCapabilities: coordinatorCapabilitiesLabels(coordCLI),
		PiRunning:               running,
		PiSessionID:             rt.piSessionID,
		PiModel:                 rt.piModel,
		MainMessages:            msgs,
		Threads:                 threads,
	}
}

func coordinatorCapabilitiesLabels(coordCLI string) []string {
	switch coordCLI {
	case "pi":
		return CoordinatorCapabilities{NativeSteer: true, MCPTools: false, Resume: true}.labels()
	case "":
		return nil
	default:
		return NewLocalCLICoordinatorAdapter(coordCLI).Capabilities().labels()
	}
}

func (m *Manager) populatePersistedProjectMeta(projectID string, st *ProjectState) {
	if mem, err := os.ReadFile(m.memoryPath(projectID)); err == nil {
		st.Memory = string(mem)
	}
	if agents, err := os.ReadFile(m.agentsMDPath(projectID)); err == nil {
		st.AgentsMD = string(agents)
	}
	if metaRaw, err := os.ReadFile(m.contextMetaPath(projectID)); err == nil {
		var meta struct {
			ContextStartAt *time.Time `json:"contextStartAt,omitempty"`
		}
		if json.Unmarshal(metaRaw, &meta) == nil {
			st.ContextStartAt = meta.ContextStartAt
		}
	}
}

// Subscribe registers an SSE subscriber channel for live events on projectID.
func (m *Manager) Subscribe(projectID string) chan StreamEvent {
	rt := m.getOrCreateProject(projectID, "", "")
	ch := make(chan StreamEvent, 64)
	rt.mu.Lock()
	rt.subscribers[ch] = struct{}{}
	rt.mu.Unlock()
	return ch
}

// Unsubscribe removes and closes a subscriber channel registered via Subscribe.
func (m *Manager) Unsubscribe(projectID string, ch chan StreamEvent) {
	rt := m.getOrCreateProject(projectID, "", "")
	rt.mu.Lock()
	if _, ok := rt.subscribers[ch]; ok {
		delete(rt.subscribers, ch)
		close(ch)
	}
	rt.mu.Unlock()
}

type mainInputSnapshot struct {
	workDir   string
	client    *piruntime.Client
	piBusy    bool
	coordBusy bool
	activeCLI string
	piSessID  string
	cliSessID string
	model     string
	piVer     string
}

func (s mainInputSnapshot) piActive() bool {
	return s.client != nil && s.client.AliveErr() == nil && (s.piBusy || s.client.IsRunning())
}

// validatedMainInput is the parsed, normalized boundary value produced once at SendMainInput.
// Level 2/3 helpers accept this unexported type and trust its invariants without re-validating.
type validatedMainInput struct {
	projectID      string
	projectName    string
	projectDir     string
	message        string
	coordinatorCLI string
	model          string
	effort         string
	provider       string
	attachments    []string
	mountedSkills  []string
}

func parseMainInput(req MainInputRequest, userHome string) (validatedMainInput, error) {
	projectID := strings.TrimSpace(req.ProjectID)
	msg := strings.TrimSpace(req.Message)
	if projectID == "" || msg == "" {
		return validatedMainInput{}, errors.New("projectId and message are required")
	}
	projectDir := strings.TrimSpace(req.ProjectDir)
	if projectDir != "" {
		projectDir = ExpandHome(projectDir, userHome)
	}
	return validatedMainInput{
		projectID:      projectID,
		projectName:    strings.TrimSpace(req.ProjectName),
		projectDir:     projectDir,
		message:        msg,
		coordinatorCLI: NormalizeCoordinatorPreference(req.CoordinatorCLI),
		model:          normalizeOptionalModel(req.Model),
		effort:         normalizeOptionalEffort(req.Effort),
		provider:       strings.TrimSpace(req.Provider),
		attachments:    normalizeAttachments(req.Attachments),
		mountedSkills:  normalizeMountedSkills(req.MountedSkills),
	}, nil
}

func normalizeAttachments(raw []string) []string {
	if len(raw) == 0 {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, att := range raw {
		if clean := strings.TrimPrefix(strings.TrimSpace(att), "inputs/"); clean != "" {
			out = append(out, clean)
		}
	}
	return out
}

func normalizeMountedSkills(raw []string) []string {
	if len(raw) == 0 {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, sk := range raw {
		clean := strings.TrimSpace(sk)
		if clean == "" || strings.Contains(clean, "..") || strings.Contains(clean, "/") {
			continue
		}
		out = append(out, clean)
	}
	return out
}

// SendMainInput starts a Coordinator turn (local Agent CLI first or Pi fallback), steers Pi if active, or queues follow-up input for busy CLIs.
func (m *Manager) SendMainInput(ctx context.Context, req MainInputRequest) (MainInputResult, error) {
	if m.closed.Load() {
		return MainInputResult{}, errors.New("project manager is closed")
	}
	in, err := parseMainInput(req, m.userHome)
	if err != nil {
		return MainInputResult{}, err
	}

	rt := m.getOrCreateProject(in.projectID, in.projectName, in.projectDir)
	snap := m.snapshotProjectForMainInput(rt, in)
	if err := validateProjectWorkDir(snap.workDir); err != nil {
		return MainInputResult{}, err
	}

	if snap.piActive() {
		return m.steerActivePiTurn(ctx, rt, in, snap)
	}
	if snap.coordBusy {
		if res, queued := m.queueLocalCLIFollowUp(rt, in, snap); queued {
			return res, nil
		}
	}

	prefCLI := m.preferredCoordinatorForRequest(in.coordinatorCLI)
	extraEnv := m.envProvider()
	engineID, binPath, err := ResolveCoordinator(ctx, m.userHome, prefCLI, extraEnv)
	if err != nil {
		return MainInputResult{}, err
	}
	if engineID == "pi" {
		return m.startPiMainTurn(ctx, rt, in)
	}
	return m.startLocalCLICoordinatorTurn(rt, in, engineID, binPath, extraEnv)
}

func (m *Manager) snapshotProjectForMainInput(rt *projectRuntime, in validatedMainInput) mainInputSnapshot {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if in.projectName != "" {
		rt.name = in.projectName
	}
	if in.projectDir != "" {
		rt.dir = in.projectDir
	}
	return mainInputSnapshot{
		workDir:   rt.dir,
		client:    rt.piClient,
		piBusy:    rt.piRunning,
		coordBusy: rt.coordinatorRunning,
		activeCLI: rt.coordinatorCLI,
		piSessID:  rt.piSessionID,
		cliSessID: rt.cliSessions[rt.coordinatorCLI],
		model:     rt.piModel,
		piVer:     rt.piVersion,
	}
}

func validateProjectWorkDir(workDir string) error {
	if workDir == "" {
		return errors.New("configure a valid local directory for this project first")
	}
	if stat, err := os.Stat(workDir); err != nil || !stat.IsDir() {
		return fmt.Errorf("project directory does not exist: %s; choose a valid local Git repository directory", workDir)
	}
	return nil
}

func (m *Manager) steerActivePiTurn(ctx context.Context, rt *projectRuntime, in validatedMainInput, snap mainInputSnapshot) (MainInputResult, error) {
	if err := snap.client.Steer(ctx, in.message); err != nil {
		return MainInputResult{}, err
	}
	rt.mu.Lock()
	rt.mainMessages = append(rt.mainMessages, MainMessage{
		ID:        fmt.Sprintf("msg-%d-%d", time.Now().UnixMilli(), m.seq.Add(1)),
		Role:      "user",
		Content:   "[Steer] " + in.message,
		CreatedAt: time.Now().UTC(),
	})
	_ = m.saveMainMessagesLocked(rt)
	rt.mu.Unlock()
	m.publish(rt, StreamEvent{
		Type:      "steer_ack",
		ProjectID: in.projectID,
		Delta:     in.message,
		Timestamp: time.Now().UTC(),
	})
	return MainInputResult{
		Mode:           "steered",
		CoordinatorCLI: "pi",
		SessionID:      snap.piSessID,
		Model:          snap.model,
		PiVersion:      snap.piVer,
		ProjectID:      in.projectID,
	}, nil
}

func (m *Manager) queueLocalCLIFollowUp(rt *projectRuntime, in validatedMainInput, snap mainInputSnapshot) (MainInputResult, bool) {
	rt.mu.Lock()
	if !rt.coordinatorRunning {
		rt.mu.Unlock()
		return MainInputResult{}, false
	}
	rt.followUpQueue = append(rt.followUpQueue, in)
	rt.mainMessages = append(rt.mainMessages, MainMessage{
		ID:        fmt.Sprintf("msg-%d-%d", time.Now().UnixMilli(), m.seq.Add(1)),
		Role:      "user",
		Content:   "[Queued Steer] " + in.message,
		CreatedAt: time.Now().UTC(),
	})
	_ = m.saveMainMessagesLocked(rt)
	rt.mu.Unlock()
	m.publish(rt, StreamEvent{
		Type:      "steer_ack",
		ProjectID: in.projectID,
		Delta:     in.message,
		Timestamp: time.Now().UTC(),
	})
	return MainInputResult{
		Mode:           "queued",
		CoordinatorCLI: snap.activeCLI,
		SessionID:      snap.cliSessID,
		ProjectID:      in.projectID,
	}, true
}

func (m *Manager) preferredCoordinatorForRequest(norm string) string {
	if norm != "auto" {
		return norm
	}
	m.mu.Lock()
	fn := m.defaultCoordinatorProvider
	m.mu.Unlock()
	if fn != nil {
		if globalPref := NormalizeCoordinatorPreference(fn()); globalPref != "" {
			return globalPref
		}
	}
	return "auto"
}

func (m *Manager) startPiMainTurn(ctx context.Context, rt *projectRuntime, in validatedMainInput) (MainInputResult, error) {
	client, info, err := m.ensurePiSession(ctx, rt, in)
	if err != nil {
		return MainInputResult{}, err
	}
	projectID := rt.id

	rt.mu.Lock()
	if rt.piRunning {
		sid, mdl, ver := rt.piSessionID, rt.piModel, rt.piVersion
		rt.mainMessages = append(rt.mainMessages, MainMessage{
			ID:        fmt.Sprintf("msg-%d-%d", time.Now().UnixMilli(), m.seq.Add(1)),
			Role:      "user",
			Content:   "[Steer] " + in.message,
			CreatedAt: time.Now().UTC(),
		})
		_ = m.saveMainMessagesLocked(rt)
		rt.mu.Unlock()
		if err := client.Steer(ctx, in.message); err != nil {
			return MainInputResult{}, err
		}
		m.publish(rt, StreamEvent{
			Type:      "steer_ack",
			ProjectID: projectID,
			Delta:     in.message,
			Timestamp: time.Now().UTC(),
		})
		return MainInputResult{Mode: "steered", CoordinatorCLI: "pi", SessionID: sid, Model: mdl, PiVersion: ver, ProjectID: projectID}, nil
	}
	assistantMsgID, sid, mdl := m.preparePiTurnLocked(rt, in.message)
	rt.mu.Unlock()

	m.publish(rt, StreamEvent{
		Type:      "status",
		ProjectID: projectID,
		MessageID: assistantMsgID,
		Delta:     "started",
		Timestamp: time.Now().UTC(),
	})

	runCtx := context.WithoutCancel(ctx)
	go m.runPiMainTurnAsync(runCtx, rt, client, in, assistantMsgID)

	return MainInputResult{
		Mode:           "started",
		CoordinatorCLI: "pi",
		SessionID:      sid,
		Model:          mdl,
		PiVersion:      info.Version,
		ProjectID:      projectID,
	}, nil
}

func (m *Manager) preparePiTurnLocked(rt *projectRuntime, msg string) (assistantMsgID, sid, mdl string) {
	now := time.Now().UTC()
	userMsgID := fmt.Sprintf("msg-%d-%d", now.UnixMilli(), m.seq.Add(1))
	assistantMsgID = fmt.Sprintf("msg-%d-%d", now.UnixMilli(), m.seq.Add(1))
	sid, mdl = rt.piSessionID, rt.piModel
	rt.piRunning = true
	rt.coordinatorRunning = true
	rt.coordinatorCLI = "pi"
	rt.activeAssistantID = assistantMsgID
	rt.mainMessages = append(rt.mainMessages,
		MainMessage{
			ID:        userMsgID,
			Role:      "user",
			Content:   msg,
			CreatedAt: now,
		},
		MainMessage{
			ID:        assistantMsgID,
			Role:      "assistant",
			Model:     mdl,
			Tools:     []ToolCallRecord{},
			CreatedAt: now,
		},
	)
	_ = m.saveMainMessagesLocked(rt)
	_ = m.saveCoordinatorMetaLocked(rt)
	return assistantMsgID, sid, mdl
}

func (m *Manager) runPiMainTurnAsync(runCtx context.Context, rt *projectRuntime, client *piruntime.Client, in validatedMainInput, assistantMsgID string) {
	projectID := rt.id
	effectivePrompt := m.enrichPrompt(projectID, in.message, in.attachments, in.mountedSkills)
	pErr := client.Prompt(runCtx, effectivePrompt)
	rt.mu.Lock()
	rt.piRunning = false
	rt.coordinatorRunning = false
	if idx := findMainMessageIdx(rt.mainMessages, assistantMsgID); idx >= 0 && pErr != nil {
		rt.mainMessages[idx].Error = pErr.Error()
	}
	if rt.activeAssistantID == assistantMsgID {
		rt.activeAssistantID = ""
	}
	_ = m.saveMainMessagesLocked(rt)
	rt.mu.Unlock()
	if pErr != nil {
		m.publish(rt, StreamEvent{
			Type:      "turn_error",
			ProjectID: projectID,
			MessageID: assistantMsgID,
			Error:     pErr.Error(),
			Timestamp: time.Now().UTC(),
		})
		return
	}
	m.publish(rt, StreamEvent{
		Type:      "turn_done",
		ProjectID: projectID,
		MessageID: assistantMsgID,
		Timestamp: time.Now().UTC(),
	})
}

func (m *Manager) startLocalCLICoordinatorTurn(
	rt *projectRuntime,
	in validatedMainInput,
	cliID, binPath string,
	extraEnv map[string]string,
) (MainInputResult, error) {
	bridge, err := m.ensureBridge(rt)
	if err != nil {
		return MainInputResult{}, err
	}

	turnCtx, cancel := context.WithCancel(context.Background())
	now := time.Now().UTC()
	userMsgID := fmt.Sprintf("msg-%d-%d", now.UnixMilli(), m.seq.Add(1))
	assistantMsgID := fmt.Sprintf("msg-%d-%d", now.UnixMilli(), m.seq.Add(1))

	rt.mu.Lock()
	projName := rt.name
	projDir := rt.dir
	resumeID := rt.cliSessions[cliID]
	rt.coordinatorCLI = cliID
	rt.coordinatorRunning = true
	rt.mainCancel = cancel
	rt.activeAssistantID = assistantMsgID
	rt.mainMessages = append(rt.mainMessages,
		MainMessage{
			ID:        userMsgID,
			Role:      "user",
			Content:   in.message,
			CreatedAt: now,
		},
		MainMessage{
			ID:        assistantMsgID,
			Role:      "assistant",
			Model:     cliID,
			Tools:     []ToolCallRecord{},
			CreatedAt: now,
		},
	)
	_ = m.saveMainMessagesLocked(rt)
	_ = m.saveCoordinatorMetaLocked(rt)
	rt.mu.Unlock()

	m.publish(rt, StreamEvent{
		Type:      "status",
		ProjectID: rt.id,
		MessageID: assistantMsgID,
		Delta:     "started",
		Timestamp: time.Now().UTC(),
	})

	go m.executeLocalCLITurnLoop(turnCtx, cancel, rt, in, cliID, binPath, projName, projDir, resumeID, assistantMsgID, bridge, extraEnv)

	return MainInputResult{
		Mode:           "started",
		CoordinatorCLI: cliID,
		SessionID:      resumeID,
		Model:          cliID,
		ProjectID:      rt.id,
	}, nil
}

func (m *Manager) executeLocalCLITurnLoop(
	turnCtx context.Context,
	turnCancel context.CancelFunc,
	rt *projectRuntime,
	in validatedMainInput,
	cliID, binPath, projName, projDir, resumeID, assistantMsgID string,
	bridge *piruntime.Bridge,
	extraEnv map[string]string,
) {
	defer turnCancel()
	adapter := NewLocalCLICoordinatorAdapter(cliID)
	effectivePrompt := m.enrichPrompt(rt.id, in.message, in.attachments, in.mountedSkills)
	cuaMCP, cuaEnv := m.activeComputerUseCoordinatorConfig()
	mergedEnv := mergeEnvMaps(extraEnv, cuaEnv)

	runErr := adapter.RunTurn(turnCtx, CoordinatorTurnRequest{
		ProjectID:       rt.id,
		ProjectName:     projName,
		ProjectDir:      projDir,
		ProjectStateDir: m.projectDir(rt.id),
		CLIID:           cliID,
		BinPath:         binPath,
		Model:           in.model,
		Effort:          in.effort,
		Prompt:          effectivePrompt,
		ResumeSessionID: resumeID,
		BridgeURL:       bridge.URL,
		BridgeToken:     bridge.Token,
		ComputerUseMCP:  cuaMCP,
		Env:             mergedEnv,
	}, m.buildLocalCLICallbacks(rt, cliID, assistantMsgID))

	nextInput := m.finishLocalCLITurn(rt, assistantMsgID, runErr)
	if runErr != nil {
		m.publish(rt, StreamEvent{
			Type:      "turn_error",
			ProjectID: rt.id,
			MessageID: assistantMsgID,
			Error:     runErr.Error(),
			Timestamp: time.Now().UTC(),
		})
		return
	}

	m.publish(rt, StreamEvent{
		Type:      "turn_done",
		ProjectID: rt.id,
		MessageID: assistantMsgID,
		Timestamp: time.Now().UTC(),
	})

	if nextInput != nil {
		nextBaseCtx := context.WithoutCancel(turnCtx)
		go m.runQueuedLocalCLITurn(nextBaseCtx, rt, *nextInput, cliID, binPath, bridge)
	}
}

func (m *Manager) buildLocalCLICallbacks(rt *projectRuntime, cliID, assistantMsgID string) CoordinatorTurnCallbacks {
	return CoordinatorTurnCallbacks{
		OnSessionID: func(sid string) {
			rt.mu.Lock()
			if rt.cliSessions == nil {
				rt.cliSessions = make(map[string]string)
			}
			if rt.cliSessions[cliID] != sid {
				rt.cliSessions[cliID] = sid
				_ = m.saveCoordinatorMetaLocked(rt)
			}
			rt.mu.Unlock()
		},
		OnModel: func(mdl string) {
			rt.mu.Lock()
			if idx := findMainMessageIdx(rt.mainMessages, assistantMsgID); idx >= 0 {
				rt.mainMessages[idx].Model = mdl
			}
			rt.mu.Unlock()
		},
		OnTextDelta: func(delta string) {
			m.appendMainDelta(rt, assistantMsgID, delta)
		},
		OnToolStart: func(callID, name, args string) {
			m.appendMainToolStart(rt, assistantMsgID, callID, name, args)
		},
		OnToolEnd: func(callID, output string, isError bool) {
			m.appendMainToolEnd(rt, assistantMsgID, callID, "", output, isError)
		},
	}
}

func (m *Manager) finishLocalCLITurn(rt *projectRuntime, assistantMsgID string, runErr error) *validatedMainInput {
	rt.mu.Lock()
	defer rt.mu.Unlock()

	if idx := findMainMessageIdx(rt.mainMessages, assistantMsgID); idx >= 0 && runErr != nil {
		rt.mainMessages[idx].Error = runErr.Error()
	}
	if rt.activeAssistantID == assistantMsgID {
		rt.activeAssistantID = ""
	}
	rt.mainCancel = nil

	var nextInput *validatedMainInput
	if runErr == nil && len(rt.followUpQueue) > 0 && !m.closed.Load() {
		nr := rt.followUpQueue[0]
		rt.followUpQueue = rt.followUpQueue[1:]
		nextInput = &nr
	}
	if nextInput == nil {
		rt.coordinatorRunning = false
	}
	_ = m.saveMainMessagesLocked(rt)
	return nextInput
}

func (m *Manager) runQueuedLocalCLITurn(baseCtx context.Context, rt *projectRuntime, queued validatedMainInput, cliID, binPath string, bridge *piruntime.Bridge) {
	qNow := time.Now().UTC()
	qAssistantID := fmt.Sprintf("msg-%d-%d", qNow.UnixMilli(), m.seq.Add(1))
	qCtx, qCancel := context.WithCancel(baseCtx)

	rt.mu.Lock()
	if m.closed.Load() {
		rt.coordinatorRunning = false
		rt.mu.Unlock()
		qCancel()
		return
	}
	qResume := rt.cliSessions[cliID]
	qProjName := rt.name
	qProjDir := rt.dir
	rt.mainCancel = qCancel
	rt.activeAssistantID = qAssistantID
	rt.mainMessages = append(rt.mainMessages, MainMessage{
		ID:        qAssistantID,
		Role:      "assistant",
		Model:     cliID,
		Tools:     []ToolCallRecord{},
		CreatedAt: qNow,
	})
	_ = m.saveMainMessagesLocked(rt)
	rt.mu.Unlock()

	m.publish(rt, StreamEvent{
		Type:      "status",
		ProjectID: rt.id,
		MessageID: qAssistantID,
		Delta:     "started",
		Timestamp: time.Now().UTC(),
	})
	m.executeLocalCLITurnLoop(qCtx, qCancel, rt, queued, cliID, binPath, qProjName, qProjDir, qResume, qAssistantID, bridge, m.envProvider())
}

// StopMainSession aborts the currently executing Coordinator turn (CLI or Pi) on projectID.
func (m *Manager) StopMainSession(ctx context.Context, projectID string) error {
	rt := m.getOrCreateProject(projectID, "", "")
	rt.mu.Lock()
	client := rt.piClient
	cancel := rt.mainCancel
	rt.mainCancel = nil
	rt.followUpQueue = nil
	rt.coordinatorRunning = false
	rt.piRunning = false
	rt.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if client != nil {
		return client.Abort(ctx)
	}
	return nil
}

// StopThread cancels an active execution thread by ID.
func (m *Manager) StopThread(projectID, threadID string) error {
	rt := m.getOrCreateProject(projectID, "", "")
	rt.mu.Lock()
	cancel := rt.threadCancels[threadID]
	var target *ExecThread
	for _, th := range rt.threads {
		if th.ID == threadID {
			target = th
			break
		}
	}
	if cancel != nil {
		cancel()
		delete(rt.threadCancels, threadID)
	}
	if target != nil && target.Status == "running" {
		target.Status = "stopped"
		target.UpdatedAt = time.Now().UTC()
		snap := cloneThread(*target)
		_ = m.saveThreadsLocked(rt)
		rt.mu.Unlock()
		m.publish(rt, StreamEvent{Type: "thread_updated", ProjectID: projectID, Thread: &snap, Timestamp: time.Now().UTC()})
		return nil
	}
	rt.mu.Unlock()
	if target == nil {
		return fmt.Errorf("thread %q not found", threadID)
	}
	return nil
}

// ExecDirectThread dispatches a standalone local CLI execution thread outside the Pi main coordinator.
func (m *Manager) ExecDirectThread(ctx context.Context, req DirectExecRequest) (*ExecThread, error) {
	in, err := parseDirectExecInput(req, m.userHome)
	if err != nil {
		return nil, err
	}
	rt := m.getOrCreateProject(in.projectID, "", in.projectDir)
	return m.dispatchThread(ctx, rt, in)
}

// ComputeBoardColumn derives the 5-column Kanban bucket for an execution thread.
func ComputeBoardColumn(status, reviewState string) string {
	switch status {
	case "running":
		return "in_progress"
	case "done":
		switch reviewState {
		case "accepted":
			return "done"
		case "rejected":
			return "blocked"
		default:
			return "pending_review"
		}
	case "failed", "stopped":
		return "blocked"
	default:
		return "backlog"
	}
}

// ReviewThread records a human acceptance or rejection decision for a completed execution thread.
func (m *Manager) ReviewThread(projectID, threadID, decision, comment string) (ExecThread, error) {
	decision = strings.TrimSpace(strings.ToLower(decision))
	var reviewState string
	switch decision {
	case "accept", "accepted":
		reviewState = "accepted"
	case "reject", "rejected":
		reviewState = "rejected"
	case "reopen", "pending_review":
		reviewState = "pending_review"
	default:
		return ExecThread{}, fmt.Errorf("invalid review decision %q", decision)
	}

	rt := m.getOrCreateProject(projectID, "", "")
	rt.mu.Lock()
	var target *ExecThread
	for _, th := range rt.threads {
		if th.ID == threadID {
			target = th
			break
		}
	}
	if target == nil {
		rt.mu.Unlock()
		return ExecThread{}, fmt.Errorf("thread %q not found", threadID)
	}
	target.ReviewState = reviewState
	target.ReviewComment = strings.TrimSpace(comment)
	target.BoardColumn = ComputeBoardColumn(target.Status, target.ReviewState)
	target.UpdatedAt = time.Now().UTC()
	snap := cloneThread(*target)
	_ = m.saveThreadsLocked(rt)
	rt.mu.Unlock()

	m.publish(rt, StreamEvent{
		Type:      "thread_updated",
		ProjectID: projectID,
		Thread:    &snap,
		Timestamp: time.Now().UTC(),
	})
	return snap, nil
}

// SaveAgentsMD persists project-level AGENTS.md instructions under SKYBOT_HOME/projects/<id>/AGENTS.md.
func (m *Manager) SaveAgentsMD(projectID, content string) error {
	path := m.agentsMDPath(projectID)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(content), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// CleanContext records a persistent /clean context boundary timestamp for projectID and resets Coordinator CLI resume sessions.
func (m *Manager) CleanContext(projectID string) (time.Time, error) {
	now := time.Now().UTC()
	path := m.contextMetaPath(projectID)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return time.Time{}, err
	}
	payload, err := json.MarshalIndent(map[string]any{"contextStartAt": now}, "", "  ")
	if err != nil {
		return time.Time{}, err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return time.Time{}, err
	}
	if err := os.Rename(tmp, path); err != nil {
		return time.Time{}, err
	}

	m.mu.Lock()
	rt := m.projects[projectID]
	m.mu.Unlock()
	if rt != nil {
		rt.mu.Lock()
		rt.cliSessions = make(map[string]string)
		_ = m.saveCoordinatorMetaLocked(rt)
		rt.mu.Unlock()
	}
	return now, nil
}

// ListSessionFiles lists files inside workspace/inputs and workspace/artifacts for projectID.
func (m *Manager) ListSessionFiles(projectID string) ([]SessionFileEntry, error) {
	out := []SessionFileEntry{}
	for _, scope := range []string{"inputs", "artifacts"} {
		root := m.workspaceScopeDir(projectID, scope)
		if _, err := os.Stat(root); errors.Is(err, os.ErrNotExist) {
			continue
		}
		entries, _, err := m.walkScopeEntries(root, scope, false)
		if err != nil {
			return nil, err
		}
		out = append(out, entries...)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Scope != out[j].Scope {
			return out[i].Scope < out[j].Scope
		}
		return out[i].Path < out[j].Path
	})
	return out, nil
}

// ReadSessionFile reads a jailed file from workspace/{inputs,artifacts}.
func (m *Manager) ReadSessionFile(projectID, scope, relPath string) ([]byte, SessionFileEntry, error) {
	parsedScope, err := parseSessionScope(scope)
	if err != nil {
		return nil, SessionFileEntry{}, err
	}
	return m.readWorkspaceFileValidated(projectID, parsedScope, "", strings.TrimSpace(relPath), defaultMaxReadBytes)
}

// WriteSessionFile writes a jailed file inside workspace/{inputs,artifacts}.
func (m *Manager) WriteSessionFile(projectID, scope, relPath string, data []byte) (SessionFileEntry, error) {
	parsedScope, err := parseSessionScope(scope)
	if err != nil {
		return SessionFileEntry{}, err
	}
	return m.writeWorkspaceFileValidated(projectID, parsedScope, "", strings.TrimSpace(relPath), data, "")
}

// DeleteSessionFile removes a jailed file inside workspace/{inputs,artifacts}.
func (m *Manager) DeleteSessionFile(projectID, scope, relPath string) error {
	parsedScope, err := parseSessionScope(scope)
	if err != nil {
		return err
	}
	return m.deleteWorkspacePathValidated(projectID, parsedScope, "", strings.TrimSpace(relPath))
}

// AddMessageReply appends a sub-thread reply to a persisted MainMessage and saves main_messages.json.
func (m *Manager) AddMessageReply(projectID, messageID, sender, cli, text string) (MainMessage, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return MainMessage{}, errors.New("reply text is required")
	}
	sender = strings.TrimSpace(sender)
	if sender == "" {
		sender = "You"
	}
	rt := m.getOrCreateProject(projectID, "", "")
	rt.mu.Lock()
	defer rt.mu.Unlock()
	idx := findMainMessageIdx(rt.mainMessages, messageID)
	if idx < 0 {
		return MainMessage{}, fmt.Errorf("message %q not found", messageID)
	}
	reply := ThreadReply{
		ID:        fmt.Sprintf("rep-%d-%d", time.Now().UnixMilli(), m.seq.Add(1)),
		Sender:    sender,
		CLI:       strings.TrimSpace(cli),
		Text:      text,
		CreatedAt: time.Now().UTC(),
	}
	rt.mainMessages[idx].Replies = append(rt.mainMessages[idx].Replies, reply)
	if err := m.saveMainMessagesLocked(rt); err != nil {
		return MainMessage{}, err
	}
	return cloneMainMessage(rt.mainMessages[idx]), nil
}

// SaveMemory replaces the persisted memory.md notes for projectID.
func (m *Manager) SaveMemory(projectID, content string) error {
	memPath := m.memoryPath(projectID)
	if err := os.MkdirAll(filepath.Dir(memPath), 0o755); err != nil {
		return err
	}
	tmp := memPath + ".tmp"
	if err := os.WriteFile(tmp, []byte(content), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, memPath)
}

// RefreshThreadDiff re-collects live Git diff inside the thread's worktree and broadcasts an update.
func (m *Manager) RefreshThreadDiff(ctx context.Context, projectID, threadID string) (ExecThread, error) {
	rt := m.getOrCreateProject(projectID, "", "")
	th, err := m.inspectThread(ctx, rt, threadID)
	if err != nil {
		return ExecThread{}, err
	}
	snap := cloneThread(th)
	m.publish(rt, StreamEvent{
		Type:      "thread_updated",
		ProjectID: projectID,
		Thread:    &snap,
		Timestamp: time.Now().UTC(),
	})
	return th, nil
}

// DeleteThread stops a thread if running, removes its isolated git worktree, and deletes it from persisted state.
func (m *Manager) DeleteThread(ctx context.Context, projectID, threadID string) error {
	rt := m.getOrCreateProject(projectID, "", "")
	rt.mu.Lock()
	cancel := rt.threadCancels[threadID]
	delete(rt.threadCancels, threadID)
	var removed *ExecThread
	kept := make([]*ExecThread, 0, len(rt.threads))
	for _, th := range rt.threads {
		if th.ID == threadID && removed == nil {
			removed = th
			continue
		}
		kept = append(kept, th)
	}
	if removed == nil {
		rt.mu.Unlock()
		return fmt.Errorf("thread %q not found", threadID)
	}
	rt.threads = kept
	repoDir := rt.dir
	_ = m.saveThreadsLocked(rt)
	rt.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if removed.WorktreeMode == "worktree" && removed.WorktreePath != "" {
		wtBase := filepath.Join(m.projectDir(projectID), "worktrees")
		_ = RemoveWorktree(ctx, repoDir, wtBase, removed.WorktreePath)
	}
	return nil
}

// CloseProject shuts down Pi runtime and running threads for a deleted project.
func (m *Manager) CloseProject(projectID string) error {
	m.mu.Lock()
	rt, ok := m.projects[projectID]
	if ok {
		delete(m.projects, projectID)
	}
	m.mu.Unlock()
	if !ok || rt == nil {
		return nil
	}
	rt.mu.Lock()
	client := rt.piClient
	bridge := rt.bridge
	mainCancel := rt.mainCancel
	cancels := make([]context.CancelFunc, 0, len(rt.threadCancels))
	for _, fn := range rt.threadCancels {
		cancels = append(cancels, fn)
	}
	rt.piClient = nil
	rt.bridge = nil
	rt.piRunning = false
	rt.coordinatorRunning = false
	rt.mainCancel = nil
	rt.followUpQueue = nil
	rt.threadCancels = map[string]context.CancelFunc{}
	rt.mu.Unlock()

	if mainCancel != nil {
		mainCancel()
	}
	for _, fn := range cancels {
		fn()
	}
	if client != nil {
		_ = client.Close()
	}
	if bridge != nil {
		_ = bridge.Close()
	}
	return nil
}

// Close shuts down all active Pi subprocesses, bridges, and running execution threads.
func (m *Manager) Close() error {
	m.closed.Store(true)
	m.mu.Lock()
	list := make([]*projectRuntime, 0, len(m.projects))
	for _, rt := range m.projects {
		list = append(list, rt)
	}
	m.mu.Unlock()

	var wg sync.WaitGroup
	for _, rt := range list {
		wg.Add(1)
		go func(p *projectRuntime) {
			defer wg.Done()
			p.mu.Lock()
			client := p.piClient
			bridge := p.bridge
			mainCancel := p.mainCancel
			cancels := make([]context.CancelFunc, 0, len(p.threadCancels))
			for _, fn := range p.threadCancels {
				cancels = append(cancels, fn)
			}
			p.piClient = nil
			p.bridge = nil
			p.piRunning = false
			p.coordinatorRunning = false
			p.mainCancel = nil
			p.followUpQueue = nil
			p.threadCancels = map[string]context.CancelFunc{}
			p.mu.Unlock()

			if mainCancel != nil {
				mainCancel()
			}
			for _, fn := range cancels {
				fn()
			}
			if client != nil {
				_ = client.Close()
			}
			if bridge != nil {
				_ = bridge.Close()
			}
		}(rt)
	}
	wg.Wait()
	return nil
}

func (m *Manager) ensureBridge(rt *projectRuntime) (*piruntime.Bridge, error) {
	rt.mu.Lock()
	existing := rt.bridge
	rt.mu.Unlock()
	if existing != nil {
		return existing, nil
	}
	bridge, err := piruntime.StartBridge(coordinatorToolDefs(), func(tCtx context.Context, _ string, name string, input json.RawMessage) (piruntime.ToolResult, error) {
		return m.executeBridgeTool(tCtx, rt, name, input)
	})
	if err != nil {
		return nil, err
	}
	rt.mu.Lock()
	if rt.bridge != nil {
		prev := rt.bridge
		rt.mu.Unlock()
		_ = bridge.Close()
		return prev, nil
	}
	rt.bridge = bridge
	rt.mu.Unlock()
	return bridge, nil
}

func (m *Manager) ensurePiSession(ctx context.Context, rt *projectRuntime, in validatedMainInput) (*piruntime.Client, piruntime.RuntimeInfo, error) {
	rt.startMu.Lock()
	defer rt.startMu.Unlock()

	extraEnv := m.envProvider()
	info := piruntime.Resolve(ctx, m.userHome, extraEnv)
	existing, workDir := m.refreshProjectForPi(rt, in)
	if existing != nil && existing.AliveErr() == nil {
		return existing, info, nil
	}
	if existing != nil {
		m.clearDeadPiClient(rt, existing)
	}
	if err := validatePiStartPreconditions(info, workDir); err != nil {
		return nil, info, err
	}

	sessionDir := filepath.Join(m.projectDir(rt.id), "pi-sessions")
	if err := os.MkdirAll(sessionDir, 0o755); err != nil {
		return nil, info, err
	}
	bridge, err := m.ensureBridge(rt)
	if err != nil {
		return nil, info, err
	}

	client, sessionID, modelLabel, err := m.startAndVerifyPiClient(ctx, rt, info, in, sessionDir, workDir, extraEnv, bridge)
	if err != nil {
		return nil, info, err
	}

	rt.mu.Lock()
	rt.piClient = client
	rt.bridge = bridge
	rt.piSessionID = sessionID
	rt.piModel = modelLabel
	rt.piVersion = info.Version
	rt.coordinatorCLI = "pi"
	rt.mu.Unlock()

	return client, info, nil
}

func (m *Manager) refreshProjectForPi(rt *projectRuntime, in validatedMainInput) (*piruntime.Client, string) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if in.projectName != "" {
		rt.name = in.projectName
	}
	if in.projectDir != "" {
		rt.dir = in.projectDir
	}
	return rt.piClient, rt.dir
}

func (m *Manager) clearDeadPiClient(rt *projectRuntime, existing *piruntime.Client) {
	rt.mu.Lock()
	rt.piClient = nil
	rt.mu.Unlock()
	_ = existing.Close()
}

func validatePiStartPreconditions(info piruntime.RuntimeInfo, workDir string) error {
	if !info.Available {
		return fmt.Errorf("%w: %s", ErrPiUnavailable, info.Message)
	}
	if !info.ModelReady {
		return fmt.Errorf("%w: add at least one model provider API key in Environment (ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY)", ErrPiModelUnconfigured)
	}
	return validateProjectWorkDir(workDir)
}

func (m *Manager) startAndVerifyPiClient(
	ctx context.Context,
	rt *projectRuntime,
	info piruntime.RuntimeInfo,
	in validatedMainInput,
	sessionDir, workDir string,
	extraEnv map[string]string,
	bridge *piruntime.Bridge,
) (*piruntime.Client, string, string, error) {
	client, err := piruntime.StartClient(ctx, piruntime.StartConfig{
		NodePath:      info.NodePath,
		PiCLIPath:     info.PiCLIPath,
		ExtensionPath: info.ExtensionPath,
		PromptPath:    info.PromptPath,
		SessionDir:    sessionDir,
		Model:         in.model,
		Provider:      in.provider,
		Cwd:           workDir,
		Env:           extraEnv,
		BridgeURL:     bridge.URL,
		BridgeToken:   bridge.Token,
		OnEvent: func(ev piruntime.Event) {
			m.handlePiEvent(rt, ev)
		},
	})
	if err != nil {
		return nil, "", "", err
	}
	snap, sErr := client.GetState(ctx)
	if sErr != nil {
		_ = client.Close()
		return nil, "", "", sErr
	}
	models, mErr := client.GetAvailableModels(ctx)
	if mErr == nil && len(models) == 0 {
		_ = client.Close()
		return nil, "", "", fmt.Errorf("%w: Pi detected no usable models; check Environment API keys or ~/.pi/agent/auth.json", ErrPiModelUnconfigured)
	}

	modelLabel := ""
	if snap.Model != nil {
		modelLabel = snap.Model.Provider + "/" + snap.Model.ID
	} else if len(models) > 0 {
		modelLabel = models[0].Provider + "/" + models[0].ID
	}
	return client, snap.SessionID, modelLabel, nil
}

func (m *Manager) handlePiEvent(rt *projectRuntime, ev piruntime.Event) {
	switch ev.Type {
	case "message_update":
		var ame struct {
			Type  string `json:"type"`
			Delta string `json:"delta"`
		}
		if json.Unmarshal(ev.AssistantMessageEvent, &ame) == nil && ame.Type == "text_delta" && ame.Delta != "" {
			rt.mu.Lock()
			msgID := rt.activeAssistantID
			rt.mu.Unlock()
			m.appendMainDelta(rt, msgID, ame.Delta)
		}
	case "tool_execution_start":
		argsStr := strings.TrimSpace(string(ev.Args))
		rt.mu.Lock()
		msgID := rt.activeAssistantID
		rt.mu.Unlock()
		m.appendMainToolStart(rt, msgID, ev.ToolCallID, ev.ToolName, argsStr)
	case "tool_execution_end":
		outSummary := summarizeToolOutput(ev.Result)
		rt.mu.Lock()
		msgID := rt.activeAssistantID
		rt.mu.Unlock()
		m.appendMainToolEnd(rt, msgID, ev.ToolCallID, ev.ToolName, outSummary, ev.IsError)
	}
}

func (m *Manager) appendMainDelta(rt *projectRuntime, msgID, delta string) {
	if delta == "" {
		return
	}
	rt.mu.Lock()
	if idx := findMainMessageIdx(rt.mainMessages, msgID); idx >= 0 {
		rt.mainMessages[idx].Content += delta
	}
	rt.mu.Unlock()
	m.publish(rt, StreamEvent{
		Type:      "text_delta",
		ProjectID: rt.id,
		MessageID: msgID,
		Delta:     delta,
		Timestamp: time.Now().UTC(),
	})
}

func (m *Manager) appendMainToolStart(rt *projectRuntime, msgID, callID, toolName, argsStr string) {
	rt.mu.Lock()
	if idx := findMainMessageIdx(rt.mainMessages, msgID); idx >= 0 {
		rt.mainMessages[idx].Tools = append(rt.mainMessages[idx].Tools, ToolCallRecord{
			ID:   callID,
			Name: toolName,
			Args: argsStr,
			Done: false,
		})
	}
	rt.mu.Unlock()
	m.publish(rt, StreamEvent{
		Type:       "tool_start",
		ProjectID:  rt.id,
		MessageID:  msgID,
		ToolCallID: callID,
		ToolName:   toolName,
		Args:       argsStr,
		Timestamp:  time.Now().UTC(),
	})
}

func (m *Manager) appendMainToolEnd(rt *projectRuntime, msgID, callID, toolName, outSummary string, isError bool) {
	rt.mu.Lock()
	resolvedName := m.finishMainToolCallLocked(rt, msgID, callID, toolName, outSummary, isError)
	rt.mu.Unlock()
	m.publish(rt, StreamEvent{
		Type:       "tool_end",
		ProjectID:  rt.id,
		MessageID:  msgID,
		ToolCallID: callID,
		ToolName:   resolvedName,
		Output:     outSummary,
		IsError:    isError,
		Timestamp:  time.Now().UTC(),
	})
}

func (m *Manager) finishMainToolCallLocked(rt *projectRuntime, msgID, callID, toolName, outSummary string, isError bool) string {
	idx := findMainMessageIdx(rt.mainMessages, msgID)
	if idx < 0 {
		return toolName
	}
	resolvedName := toolName
	for tIdx := range rt.mainMessages[idx].Tools {
		tool := &rt.mainMessages[idx].Tools[tIdx]
		if tool.ID != callID {
			continue
		}
		if resolvedName == "" {
			resolvedName = tool.Name
		}
		tool.Output = outSummary
		tool.IsError = isError
		tool.Done = true
		break
	}
	_ = m.saveMainMessagesLocked(rt)
	return resolvedName
}

// validatedDispatchInput is the parsed, normalized L0 boundary value for execution thread dispatch.
type validatedDispatchInput struct {
	projectID     string
	projectDir    string
	threadID      string
	title         string
	prompt        string
	cli           string
	employeeName  string
	wait          bool
	attachments   []string
	mountedSkills []string
}

func parseDirectExecInput(req DirectExecRequest, userHome string) (validatedDispatchInput, error) {
	projectID := strings.TrimSpace(req.ProjectID)
	prompt := strings.TrimSpace(req.Prompt)
	if projectID == "" || prompt == "" {
		return validatedDispatchInput{}, errors.New("projectId and prompt are required")
	}
	projectDir := strings.TrimSpace(req.ProjectDir)
	if projectDir != "" {
		projectDir = ExpandHome(projectDir, userHome)
	}
	return parseDispatchInput(projectID, projectDir, req.ThreadID, req.Title, prompt, req.CLI, req.EmployeeName, !req.Async, req.Attachments, req.MountedSkills), nil
}

func parseBridgeDispatchInput(projectID string, raw json.RawMessage) (validatedDispatchInput, error) {
	var in struct {
		Title        string `json:"title"`
		Prompt       string `json:"prompt"`
		CLI          string `json:"cli"`
		EmployeeName string `json:"employee_name"`
		Wait         *bool  `json:"wait"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return validatedDispatchInput{}, err
	}
	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		return validatedDispatchInput{}, errors.New("prompt is required")
	}
	wait := true
	if in.Wait != nil {
		wait = *in.Wait
	}
	return parseDispatchInput(projectID, "", "", in.Title, prompt, in.CLI, in.EmployeeName, wait, nil, nil), nil
}

func parseDispatchInput(
	projectID, projectDir, threadID, title, prompt, cli, employeeName string,
	wait bool,
	attachments, mountedSkills []string,
) validatedDispatchInput {
	cleanTitle := strings.TrimSpace(title)
	if cleanTitle == "" {
		cleanTitle = tailTitle(prompt)
	}
	return validatedDispatchInput{
		projectID:     projectID,
		projectDir:    projectDir,
		threadID:      strings.TrimSpace(threadID),
		title:         cleanTitle,
		prompt:        prompt,
		cli:           strings.TrimSpace(strings.ToLower(cli)),
		employeeName:  strings.TrimSpace(employeeName),
		wait:          wait,
		attachments:   normalizeAttachments(attachments),
		mountedSkills: normalizeMountedSkills(mountedSkills),
	}
}

func (m *Manager) executeBridgeTool(ctx context.Context, rt *projectRuntime, name string, raw json.RawMessage) (piruntime.ToolResult, error) {
	switch name {
	case "project_list_threads":
		return m.bridgeToolListThreads(rt)
	case "project_dispatch_thread":
		return m.bridgeToolDispatchThread(ctx, rt, raw)
	case "project_inspect_thread":
		return m.bridgeToolInspectThread(ctx, rt, raw)
	case "project_stop_thread":
		return m.bridgeToolStopThread(rt, raw)
	case "project_memory_read":
		return m.bridgeToolMemoryRead(rt)
	case "project_memory_write":
		return m.bridgeToolMemoryWrite(rt, raw)
	case "project_artifact_write":
		return m.bridgeToolArtifactWrite(rt, raw)
	case "browser":
		return m.bridgeToolBrowser(ctx, rt, raw)
	case "computer_use":
		return m.bridgeToolComputerUse(ctx, raw)
	default:
		return piruntime.ToolResult{}, fmt.Errorf("unknown bridge tool %q", name)
	}
}

func (m *Manager) bridgeToolListThreads(rt *projectRuntime) (piruntime.ToolResult, error) {
	rt.mu.Lock()
	items := make([]map[string]any, 0, len(rt.threads))
	for _, th := range rt.threads {
		items = append(items, map[string]any{
			"id":           th.ID,
			"title":        th.Title,
			"cli":          th.CLI,
			"branch":       th.Branch,
			"worktreeMode": th.WorktreeMode,
			"worktreePath": th.WorktreePath,
			"status":       th.Status,
			"diffSummary":  th.DiffSummary,
			"updatedAt":    th.UpdatedAt,
		})
	}
	rt.mu.Unlock()
	b, _ := json.MarshalIndent(items, "", "  ")
	return piruntime.TextToolResult(string(b), map[string]any{"count": len(items)}), nil
}

func (m *Manager) bridgeToolDispatchThread(ctx context.Context, rt *projectRuntime, raw json.RawMessage) (piruntime.ToolResult, error) {
	in, err := parseBridgeDispatchInput(rt.id, raw)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	th, err := m.dispatchThread(ctx, rt, in)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	payload, _ := json.MarshalIndent(map[string]any{
		"threadId":     th.ID,
		"title":        th.Title,
		"cli":          th.CLI,
		"branch":       th.Branch,
		"worktreeMode": th.WorktreeMode,
		"worktreePath": th.WorktreePath,
		"status":       th.Status,
		"exitCode":     th.ExitCode,
		"diffSummary":  th.DiffSummary,
		"diffFiles":    th.DiffFiles,
		"outputTail":   tailString(th.Output, 4000),
	}, "", "  ")
	return piruntime.TextToolResult(string(payload), map[string]any{"threadId": th.ID, "status": th.Status}), nil
}

func (m *Manager) bridgeToolInspectThread(ctx context.Context, rt *projectRuntime, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	th, err := m.inspectThread(ctx, rt, in.ThreadID)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	payload, _ := json.MarshalIndent(map[string]any{
		"threadId":     th.ID,
		"title":        th.Title,
		"cli":          th.CLI,
		"branch":       th.Branch,
		"worktreePath": th.WorktreePath,
		"status":       th.Status,
		"diffSummary":  th.DiffSummary,
		"diffFiles":    th.DiffFiles,
		"outputTail":   tailString(th.Output, 6000),
	}, "", "  ")
	return piruntime.TextToolResult(string(payload), map[string]any{"threadId": th.ID}), nil
}

func (m *Manager) bridgeToolStopThread(rt *projectRuntime, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	if err := m.StopThread(rt.id, in.ThreadID); err != nil {
		return piruntime.ToolResult{}, err
	}
	return piruntime.TextToolResult("Stopped thread "+in.ThreadID, map[string]any{"threadId": in.ThreadID}), nil
}

func (m *Manager) bridgeToolMemoryRead(rt *projectRuntime) (piruntime.ToolResult, error) {
	data, err := os.ReadFile(m.memoryPath(rt.id))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return piruntime.TextToolResult("(No persistent memory recorded for this project yet)", nil), nil
		}
		return piruntime.ToolResult{}, err
	}
	return piruntime.TextToolResult(string(data), nil), nil
}

func (m *Manager) bridgeToolMemoryWrite(rt *projectRuntime, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		Entry string `json:"entry"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	entry := strings.TrimSpace(in.Entry)
	if entry == "" {
		return piruntime.ToolResult{}, errors.New("entry is required")
	}
	memPath := m.memoryPath(rt.id)
	_ = os.MkdirAll(filepath.Dir(memPath), 0o755)
	line := fmt.Sprintf("- [%s] %s\n", time.Now().Format("2006-01-02 15:04"), entry)
	f, err := os.OpenFile(memPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	_, wErr := f.WriteString(line)
	_ = f.Close()
	if wErr != nil {
		return piruntime.ToolResult{}, wErr
	}
	return piruntime.TextToolResult("Recorded project memory: "+entry, nil), nil
}

func (m *Manager) bridgeToolArtifactWrite(rt *projectRuntime, raw json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		Path     string `json:"path"`
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	payload := []byte(in.Content)
	if strings.EqualFold(strings.TrimSpace(in.Encoding), "base64") {
		decoded, bErr := base64.StdEncoding.DecodeString(in.Content)
		if bErr != nil {
			return piruntime.ToolResult{}, fmt.Errorf("invalid base64 content: %w", bErr)
		}
		payload = decoded
	}
	entry, err := m.WriteSessionFile(rt.id, "artifacts", in.Path, payload)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	m.publish(rt, StreamEvent{
		Type:      "artifact_written",
		ProjectID: rt.id,
		Output:    entry.Path,
		Timestamp: time.Now().UTC(),
	})
	return piruntime.TextToolResult(fmt.Sprintf("Wrote artifact artifacts/%s (%d bytes)", entry.Path, entry.Size), map[string]any{"path": entry.Path, "mediaType": entry.MediaType}), nil
}

func (m *Manager) bridgeToolBrowser(ctx context.Context, rt *projectRuntime, raw json.RawMessage) (piruntime.ToolResult, error) {
	m.mu.Lock()
	bm := m.browserMgr
	m.mu.Unlock()
	if bm == nil {
		return piruntime.ToolResult{}, errors.New("browser service unavailable")
	}
	var in localbrowser.ActionInput
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	res, err := bm.ExecuteAuthorized(ctx, rt.id, in)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	shot := res.Screenshot
	mimeType := res.MIMEType
	res.Screenshot = ""
	res.MIMEType = ""
	encoded, _ := json.MarshalIndent(res, "", "  ")
	blocks := []piruntime.ContentBlock{{Type: "text", Text: string(encoded)}}
	if shot != "" {
		blocks = append(blocks, piruntime.ImageContentBlock(shot, mimeType))
	}
	return piruntime.ToolResult{
		Content: blocks,
		Details: map[string]any{
			"action":   res.Action,
			"url":      res.URL,
			"title":    res.Title,
			"targetId": res.TargetID,
		},
	}, nil
}

func (m *Manager) activeComputerUseCoordinatorConfig() (map[string]any, map[string]string) {
	m.mu.Lock()
	cm := m.computerUseMgr
	m.mu.Unlock()
	if cm == nil {
		return nil, nil
	}
	cfg, ok := cm.MCPServerConfig()
	if !ok {
		return nil, nil
	}
	ep, _ := cm.ActiveEndpoint()
	env := map[string]string{
		"CUA_DRIVER_EMBEDDED":        "1",
		"CUA_DRIVER_PERMISSION_MODE": "standard",
	}
	if ep.HostBundleID != "" {
		env["CUA_DRIVER_HOST_BUNDLE_ID"] = ep.HostBundleID
	}
	return cfg, env
}

func mergeEnvMaps(base, overlay map[string]string) map[string]string {
	if len(overlay) == 0 {
		return base
	}
	out := make(map[string]string, len(base)+len(overlay))
	maps.Copy(out, base)
	maps.Copy(out, overlay)
	return out
}

func (m *Manager) bridgeToolComputerUse(ctx context.Context, raw json.RawMessage) (piruntime.ToolResult, error) {
	m.mu.Lock()
	cm := m.computerUseMgr
	m.mu.Unlock()
	if cm == nil {
		return piruntime.ToolResult{}, errors.New("computer-use is disabled; enable it in Settings -> Agent Isolation")
	}
	if _, ok := cm.ActiveEndpoint(); !ok {
		return piruntime.ToolResult{}, errors.New("computer-use is disabled; enable it in Settings -> Agent Isolation")
	}
	var in struct {
		Tool      string         `json:"tool"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return piruntime.ToolResult{}, err
	}
	toolName := strings.TrimSpace(in.Tool)
	if toolName == "" {
		return piruntime.ToolResult{}, errors.New("computer_use tool is required")
	}
	if toolName == "list_tools" {
		listed, err := cm.ListTools(ctx)
		if err != nil {
			return piruntime.ToolResult{}, err
		}
		return piruntime.TextToolResult(string(listed), map[string]any{"tool": "list_tools"}), nil
	}
	res, err := cm.CallTool(ctx, toolName, in.Arguments)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	encoded, _ := json.MarshalIndent(res, "", "  ")
	blocks := []piruntime.ContentBlock{{Type: "text", Text: string(encoded)}}
	for _, img := range res.Images {
		blocks = append(blocks, piruntime.ImageContentBlock(img.Data, img.MIMEType))
	}
	return piruntime.ToolResult{
		Content: blocks,
		Details: map[string]any{"tool": res.Tool, "isError": res.IsError},
	}, nil
}

func (m *Manager) dispatchThread(ctx context.Context, rt *projectRuntime, in validatedDispatchInput) (*ExecThread, error) {
	rt.mu.Lock()
	repoDir := rt.dir
	rt.mu.Unlock()
	if repoDir == "" {
		return nil, errors.New("project directory is not set")
	}

	resolvedCLI, cliBin, err := ResolveCLI(ctx, m.userHome, in.cli)
	if err != nil {
		return nil, err
	}

	th, wtErr := m.prepareExecThread(ctx, rt, repoDir, in, resolvedCLI)
	if wtErr != nil {
		return nil, wtErr
	}

	baseCtx := context.WithoutCancel(ctx)
	runCtx, cancel := context.WithTimeout(baseCtx, 5*time.Minute)
	createdSnap := m.registerExecThread(rt, th, cancel)
	m.publish(rt, StreamEvent{
		Type:      "thread_created",
		ProjectID: rt.id,
		Thread:    &createdSnap,
		Timestamp: time.Now().UTC(),
	})

	envMap := m.envProvider()
	effectivePrompt := m.enrichPrompt(rt.id, in.prompt, in.attachments, in.mountedSkills)
	doneCh := make(chan ExecThread, 1)
	go m.runExecThreadWorker(baseCtx, runCtx, cancel, rt, th, cliBin, effectivePrompt, envMap, doneCh)

	if !in.wait {
		return &createdSnap, nil
	}
	select {
	case finished := <-doneCh:
		return &finished, nil
	case <-ctx.Done():
		cancel()
		return &createdSnap, ctx.Err()
	}
}

func (m *Manager) prepareExecThread(ctx context.Context, rt *projectRuntime, repoDir string, in validatedDispatchInput, resolvedCLI string) (*ExecThread, error) {
	threadID := in.threadID
	if threadID == "" {
		threadID = fmt.Sprintf("th-%d-%d", time.Now().UnixMilli(), m.seq.Add(1))
	}
	emp := in.employeeName
	if emp == "" {
		emp = defaultEmployeeForCLI(resolvedCLI)
	}

	worktreeBase := filepath.Join(m.projectDir(rt.id), "worktrees")
	workDir, mode, branch, wtErr := PrepareWorktree(ctx, repoDir, worktreeBase, threadID, in.title)
	if wtErr != nil && workDir == "" {
		return nil, wtErr
	}

	now := time.Now().UTC()
	return &ExecThread{
		ID:           threadID,
		ProjectID:    rt.id,
		Title:        in.title,
		Prompt:       in.prompt,
		CLI:          resolvedCLI,
		EmployeeName: emp,
		WorktreePath: workDir,
		WorktreeMode: mode,
		Branch:       branch,
		Status:       "running",
		BoardColumn:  "in_progress",
		DiffFiles:    []DiffFile{},
		CreatedAt:    now,
		UpdatedAt:    now,
	}, nil
}

func (m *Manager) registerExecThread(rt *projectRuntime, th *ExecThread, cancel context.CancelFunc) ExecThread {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.threads = append([]*ExecThread{th}, rt.threads...)
	rt.threadCancels[th.ID] = cancel
	_ = m.saveThreadsLocked(rt)
	return cloneThread(*th)
}

func (m *Manager) runExecThreadWorker(
	baseCtx context.Context,
	runCtx context.Context,
	cancel context.CancelFunc,
	rt *projectRuntime,
	th *ExecThread,
	cliBin, effectivePrompt string,
	envMap map[string]string,
	doneCh chan<- ExecThread,
) {
	defer cancel()
	var lastFlush time.Time
	exitCode, fullOut, runErr := RunLocalCLI(runCtx, th.CLI, cliBin, th.WorktreePath, effectivePrompt, envMap, func(chunk string) {
		m.appendExecThreadChunk(rt, th, chunk, &lastFlush)
	})

	diffCtx, diffCancel := context.WithTimeout(baseCtx, 5*time.Second)
	diffSummary, diffFiles := CollectDiff(diffCtx, th.WorktreePath)
	diffCancel()

	finalSnap := m.finalizeExecThread(rt, th, exitCode, fullOut, runErr, diffSummary, diffFiles)
	m.publish(rt, StreamEvent{
		Type:      "thread_updated",
		ProjectID: rt.id,
		Thread:    &finalSnap,
		Timestamp: time.Now().UTC(),
	})
	doneCh <- finalSnap
}

func (m *Manager) appendExecThreadChunk(rt *projectRuntime, th *ExecThread, chunk string, lastFlush *time.Time) {
	rt.mu.Lock()
	if len(th.Output) < maxOutputBytes {
		th.Output += chunk
	}
	th.UpdatedAt = time.Now().UTC()
	shouldBroadcast := time.Since(*lastFlush) >= 250*time.Millisecond
	var snap ExecThread
	if shouldBroadcast {
		*lastFlush = time.Now()
		snap = cloneThread(*th)
	}
	rt.mu.Unlock()
	if shouldBroadcast {
		m.publish(rt, StreamEvent{
			Type:      "thread_updated",
			ProjectID: rt.id,
			Thread:    &snap,
			Timestamp: time.Now().UTC(),
		})
	}
}

func (m *Manager) finalizeExecThread(rt *projectRuntime, th *ExecThread, exitCode int, fullOut string, runErr error, diffSummary string, diffFiles []DiffFile) ExecThread {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	delete(rt.threadCancels, th.ID)
	th.Output = fullOut
	th.ExitCode = exitCode
	th.DiffSummary = diffSummary
	th.DiffFiles = diffFiles
	th.UpdatedAt = time.Now().UTC()
	switch {
	case th.Status == "stopped":
		// Keep stopped status set by StopThread.
	case runErr != nil:
		th.Status = "failed"
		th.Error = runErr.Error()
	default:
		th.Status = "done"
		if th.ReviewState == "" {
			th.ReviewState = "pending_review"
		}
	}
	th.BoardColumn = ComputeBoardColumn(th.Status, th.ReviewState)
	_ = m.saveThreadsLocked(rt)
	return cloneThread(*th)
}

func (m *Manager) inspectThread(ctx context.Context, rt *projectRuntime, threadID string) (ExecThread, error) {
	rt.mu.Lock()
	var target *ExecThread
	for _, th := range rt.threads {
		if th.ID == threadID {
			target = th
			break
		}
	}
	if target == nil {
		rt.mu.Unlock()
		return ExecThread{}, fmt.Errorf("thread %q not found", threadID)
	}
	workDir := target.WorktreePath
	rt.mu.Unlock()

	diffSummary, diffFiles := CollectDiff(ctx, workDir)

	rt.mu.Lock()
	target.DiffSummary = diffSummary
	target.DiffFiles = diffFiles
	target.UpdatedAt = time.Now().UTC()
	snap := cloneThread(*target)
	_ = m.saveThreadsLocked(rt)
	rt.mu.Unlock()

	return snap, nil
}

func (m *Manager) getOrCreateProject(projectID, name, dir string) *projectRuntime {
	m.mu.Lock()
	provider := m.projectDirProvider
	rt, ok := m.projects[projectID]
	if !ok {
		resolvedDir := dir
		if resolvedDir == "" && provider != nil {
			resolvedDir = ExpandHome(provider(projectID), m.userHome)
		}
		rt = &projectRuntime{
			id:            projectID,
			name:          name,
			dir:           resolvedDir,
			threadCancels: make(map[string]context.CancelFunc),
			cliSessions:   make(map[string]string),
			subscribers:   make(map[chan StreamEvent]struct{}),
		}
		m.loadThreadsLocked(rt)
		m.loadMainMessagesLocked(rt)
		m.loadCoordinatorMetaLocked(rt)
		m.projects[projectID] = rt
		m.mu.Unlock()
		return rt
	}
	m.mu.Unlock()
	rt.mu.Lock()
	if name != "" {
		rt.name = name
	}
	if dir != "" {
		rt.dir = dir
	} else if rt.dir == "" && provider != nil {
		rt.dir = ExpandHome(provider(projectID), m.userHome)
	}
	rt.mu.Unlock()
	return rt
}

func (m *Manager) projectDir(projectID string) string {
	safe := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, projectID)
	if safe == "" {
		safe = "default"
	}
	return filepath.Join(m.skybotHome, "projects", safe)
}

func (m *Manager) threadsPath(projectID string) string {
	return filepath.Join(m.projectDir(projectID), "threads.json")
}

func (m *Manager) memoryPath(projectID string) string {
	return filepath.Join(m.projectDir(projectID), "memory.md")
}

func (m *Manager) agentsMDPath(projectID string) string {
	return filepath.Join(m.projectDir(projectID), "AGENTS.md")
}

func (m *Manager) contextMetaPath(projectID string) string {
	return filepath.Join(m.projectDir(projectID), "context_meta.json")
}

func (m *Manager) coordinatorMetaPath(projectID string) string {
	return filepath.Join(m.projectDir(projectID), "coordinator_meta.json")
}

func (m *Manager) loadCoordinatorMetaLocked(rt *projectRuntime) {
	if m.skybotHome == "" {
		return
	}
	raw, err := os.ReadFile(m.coordinatorMetaPath(rt.id))
	if err != nil {
		return
	}
	var meta struct {
		CoordinatorCLI string            `json:"coordinatorCli,omitempty"`
		CLISessions    map[string]string `json:"cliSessions,omitempty"`
	}
	if json.Unmarshal(raw, &meta) == nil {
		rt.coordinatorCLI = meta.CoordinatorCLI
		if meta.CLISessions != nil {
			rt.cliSessions = meta.CLISessions
		}
	}
}

func (m *Manager) saveCoordinatorMetaLocked(rt *projectRuntime) error {
	if m.skybotHome == "" {
		return nil
	}
	path := m.coordinatorMetaPath(rt.id)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	payload, err := json.MarshalIndent(map[string]any{
		"coordinatorCli": rt.coordinatorCLI,
		"cliSessions":    rt.cliSessions,
	}, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (m *Manager) workspaceScopeDir(projectID, scope string) string {
	return filepath.Join(m.projectDir(projectID), "workspace", scope)
}

func (m *Manager) enrichPrompt(projectID, rawPrompt string, attachments, mountedSkills []string) string {
	var sections []string
	if s := m.promptPersonalMemorySection(); s != "" {
		sections = append(sections, s)
	}
	if s := m.promptAgentsMDSection(projectID); s != "" {
		sections = append(sections, s)
	}
	if s := m.promptAttachmentsSection(projectID, attachments); s != "" {
		sections = append(sections, s)
	}
	if s := m.promptMountedSkillsSection(mountedSkills); s != "" {
		sections = append(sections, s)
	}

	artDir := m.workspaceScopeDir(projectID, "artifacts")
	sections = append(sections, "[Session Artifacts Directory]\n"+artDir)
	return strings.Join(sections, "\n\n") + "\n\n[User Request]\n" + rawPrompt
}

func (m *Manager) promptPersonalMemorySection() string {
	m.mu.Lock()
	memFn := m.personalMemoryProvider
	m.mu.Unlock()
	if memFn == nil {
		return ""
	}
	pm := strings.TrimSpace(memFn())
	if pm == "" {
		return ""
	}
	return "[Personal Memory]\n" + pm
}

func (m *Manager) promptAgentsMDSection(projectID string) string {
	agentsRaw, err := os.ReadFile(m.agentsMDPath(projectID))
	if err != nil {
		return ""
	}
	txt := strings.TrimSpace(string(agentsRaw))
	if txt == "" {
		return ""
	}
	return "[Project AGENTS.md]\n" + tailString(txt, 2400)
}

func (m *Manager) promptAttachmentsSection(projectID string, attachments []string) string {
	if len(attachments) == 0 {
		return ""
	}
	attLines := make([]string, 0, len(attachments))
	for _, cleanAtt := range attachments {
		if data, entry, err := m.readWorkspaceFileValidated(projectID, scopeInputs, "", cleanAtt, defaultMaxReadBytes); err == nil {
			absPath := filepath.Join(m.workspaceScopeDir(projectID, string(scopeInputs)), entry.Path)
			preview := tailString(string(data), 1600)
			attLines = append(attLines, fmt.Sprintf("- inputs/%s (%s):\n%s", entry.Path, absPath, preview))
		} else {
			attLines = append(attLines, "- "+cleanAtt)
		}
	}
	return "[Attached Input Files]\n" + strings.Join(attLines, "\n")
}

func (m *Manager) promptMountedSkillsSection(mountedSkills []string) string {
	if len(mountedSkills) == 0 || m.userHome == "" {
		return ""
	}
	var skLines []string
	for _, skName := range mountedSkills {
		if entry := m.readMountedSkillEntry(skName); entry != "" {
			skLines = append(skLines, entry)
		}
	}
	if len(skLines) == 0 {
		return ""
	}
	return "[Mounted Skills]\n" + strings.Join(skLines, "\n\n")
}

func (m *Manager) readMountedSkillEntry(cleanName string) string {
	for _, dir := range []string{
		filepath.Join(m.userHome, ".claude", "skills", cleanName, "SKILL.md"),
		filepath.Join(m.userHome, ".agents", "skills", cleanName, "SKILL.md"),
	} {
		if raw, err := os.ReadFile(dir); err == nil {
			return fmt.Sprintf("### Skill: %s\n%s", cleanName, tailString(string(raw), 2400))
		}
	}
	return ""
}

func (m *Manager) mainMessagesPath(projectID string) string {
	return filepath.Join(m.projectDir(projectID), "main_messages.json")
}

func (m *Manager) loadMainMessagesLocked(rt *projectRuntime) {
	if m.skybotHome == "" {
		return
	}
	raw, err := os.ReadFile(m.mainMessagesPath(rt.id))
	if err != nil {
		return
	}
	var list []MainMessage
	if json.Unmarshal(raw, &list) == nil {
		rt.mainMessages = list
	}
}

func (m *Manager) saveMainMessagesLocked(rt *projectRuntime) error {
	if m.skybotHome == "" {
		return nil
	}
	path := m.mainMessagesPath(rt.id)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	list := make([]MainMessage, 0, len(rt.mainMessages))
	for _, msg := range rt.mainMessages {
		list = append(list, cloneMainMessage(msg))
	}
	payload, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func findMainMessageIdx(list []MainMessage, id string) int {
	if id == "" {
		return -1
	}
	for i, l := range slices.Backward(list) {
		if l.ID == id {
			return i
		}
	}
	return -1
}

func cloneMainMessage(in MainMessage) MainMessage {
	out := in
	if in.Tools != nil {
		out.Tools = append([]ToolCallRecord(nil), in.Tools...)
	} else {
		out.Tools = []ToolCallRecord{}
	}
	if in.Replies != nil {
		out.Replies = append([]ThreadReply(nil), in.Replies...)
	} else {
		out.Replies = []ThreadReply{}
	}
	return out
}

func (m *Manager) loadThreadsLocked(rt *projectRuntime) {
	if m.skybotHome == "" {
		return
	}
	raw, err := os.ReadFile(m.threadsPath(rt.id))
	if err != nil {
		return
	}
	var list []ExecThread
	if json.Unmarshal(raw, &list) == nil {
		sort.SliceStable(list, func(i, j int) bool {
			return list[i].CreatedAt.After(list[j].CreatedAt)
		})
		for i := range list {
			item := list[i]
			if item.Status == "running" {
				item.Status = "stopped"
			}
			rt.threads = append(rt.threads, &item)
		}
	}
}

func (m *Manager) saveThreadsLocked(rt *projectRuntime) error {
	if m.skybotHome == "" {
		return nil
	}
	path := m.threadsPath(rt.id)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	list := make([]ExecThread, 0, len(rt.threads))
	for _, th := range rt.threads {
		list = append(list, cloneThread(*th))
	}
	payload, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (m *Manager) publish(rt *projectRuntime, ev StreamEvent) {
	rt.mu.Lock()
	subs := make([]chan StreamEvent, 0, len(rt.subscribers))
	for ch := range rt.subscribers {
		subs = append(subs, ch)
	}
	rt.mu.Unlock()

	for _, ch := range subs {
		select {
		case ch <- ev:
		default:
			// Drop oldest event if a consumer is slow? Non-blocking keeps Pi RPC loop unblocked.
		}
	}
}

func cloneThread(in ExecThread) ExecThread {
	out := in
	if in.DiffFiles != nil {
		out.DiffFiles = append([]DiffFile(nil), in.DiffFiles...)
	} else {
		out.DiffFiles = []DiffFile{}
	}
	return out
}

func tailTitle(prompt string) string {
	p := strings.TrimSpace(strings.ReplaceAll(prompt, "\n", " "))
	runes := []rune(p)
	if len(runes) > 28 {
		return string(runes[:28])
	}
	return p
}

func tailString(s string, maxChars int) string {
	if len(s) <= maxChars {
		return s
	}
	return "...(truncated)...\n" + s[len(s)-maxChars:]
}

func summarizeToolOutput(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var parsed struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if json.Unmarshal(raw, &parsed) == nil && len(parsed.Content) > 0 {
		var parts []string
		for _, c := range parsed.Content {
			if c.Text != "" {
				parts = append(parts, c.Text)
			}
		}
		if len(parts) > 0 {
			return tailString(strings.Join(parts, "\n"), 1200)
		}
	}
	return tailString(strings.TrimSpace(string(raw)), 1200)
}

func defaultEmployeeForCLI(cli string) string {
	switch cli {
	case "claude":
		return "Backend Engineer"
	case "codex":
		return "Security Reviewer"
	case "agy":
		return "Architecture Researcher"
	case "qwen":
		return "Ops Analyst"
	default:
		return "Execution Specialist"
	}
}

func coordinatorToolDefs() []piruntime.ToolDef {
	defs := projectThreadToolDefs()
	defs = append(defs, projectWorkspaceToolDefs()...)
	defs = append(defs, browserToolDef(), computerUseToolDef())
	return defs
}

func projectThreadToolDefs() []piruntime.ToolDef {
	return []piruntime.ToolDef{
		{
			Name:        "project_list_threads",
			Label:       "List Execution Threads",
			Description: "List existing execution threads, worktree paths, branches, and statuses for this project.",
			Parameters: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:        "project_dispatch_thread",
			Label:       "Dispatch Execution Thread",
			Description: "Create an isolated Git worktree branch and run a local coding CLI (claude/codex/agy/qwen/auto) to implement, investigate, or test a task.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"title":         map[string]any{"type": "string", "description": "Short task title for the execution thread"},
					"prompt":        map[string]any{"type": "string", "description": "Complete self-contained instructions for the local CLI worker"},
					"cli":           map[string]any{"type": "string", "description": "Local CLI ID: auto, claude, codex, agy, or qwen"},
					"employee_name": map[string]any{"type": "string", "description": "Optional digital employee label"},
					"wait":          map[string]any{"type": "boolean", "description": "Whether to wait for completion and return diff/output (default true)"},
				},
				"required": []string{"prompt"},
			},
		},
		{
			Name:        "project_inspect_thread",
			Label:       "Inspect Thread & Diff",
			Description: "Inspect an execution thread's latest output tail and live Git diff summary/files.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"thread_id": map[string]any{"type": "string", "description": "Target thread ID"},
				},
				"required": []string{"thread_id"},
			},
		},
		{
			Name:        "project_stop_thread",
			Label:       "Stop Thread",
			Description: "Stop a running execution thread.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"thread_id": map[string]any{"type": "string", "description": "Target thread ID"},
				},
				"required": []string{"thread_id"},
			},
		},
	}
}

func projectWorkspaceToolDefs() []piruntime.ToolDef {
	return []piruntime.ToolDef{
		{
			Name:        "project_memory_read",
			Label:       "Read Project Memory",
			Description: "Read persistent markdown memory notes for this project.",
			Parameters: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:        "project_memory_write",
			Label:       "Write Project Memory",
			Description: "Append a durable architectural decision or fact to the project's memory.md.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"entry": map[string]any{"type": "string", "description": "Concise markdown bullet entry to persist"},
				},
				"required": []string{"entry"},
			},
		},
		{
			Name:        "project_artifact_write",
			Label:       "Write Artifact",
			Description: "Write a report, HTML preview, CSV, SVG, design doc, or binary artifact file (via encoding=\"base64\") into workspace/artifacts/.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path":     map[string]any{"type": "string", "description": "Relative filename under artifacts/, e.g. summary.md or report.html"},
					"content":  map[string]any{"type": "string", "description": "UTF-8 file content or base64 payload when encoding=base64"},
					"encoding": map[string]any{"type": "string", "description": "Optional: 'utf8' (default) or 'base64' for binary files"},
				},
				"required": []string{"path", "content"},
			},
		},
	}
}

func browserToolDef() piruntime.ToolDef {
	return piruntime.ToolDef{
		Name:        "browser",
		Label:       "Browser Action",
		Description: "Inspect or interact with the user's SkyBot embedded browser or attached local Chrome (requires Agent control enabled). Actions: tabs, observe, navigate, click, type, key, scroll, screenshot.",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"action":     map[string]any{"type": "string", "enum": []string{"tabs", "observe", "navigate", "click", "type", "key", "scroll", "screenshot"}, "description": "Browser action to perform"},
				"targetId":   map[string]any{"type": "string", "description": "Optional tab targetId returned by tabs"},
				"url":        map[string]any{"type": "string", "description": "http:// or https:// URL for navigate"},
				"ref":        map[string]any{"type": "string", "description": "Element ref from observe snapshot, e.g. @s1:e3"},
				"selector":   map[string]any{"type": "string", "description": "CSS selector fallback for click or type"},
				"role":       map[string]any{"type": "string", "description": "ARIA role for name lookup"},
				"name":       map[string]any{"type": "string", "description": "Accessible label text for element lookup"},
				"text":       map[string]any{"type": "string", "description": "Text to insert for type action"},
				"key":        map[string]any{"type": "string", "description": "Key name for key action, e.g. Enter, Escape, Tab"},
				"x":          map[string]any{"type": "number", "description": "Viewport X coordinate"},
				"y":          map[string]any{"type": "number", "description": "Viewport Y coordinate"},
				"deltaX":     map[string]any{"type": "number", "description": "Horizontal scroll delta"},
				"deltaY":     map[string]any{"type": "number", "description": "Vertical scroll delta"},
				"screenshot": map[string]any{"type": "boolean", "description": "Include PNG screenshot in response"},
			},
			"required": []string{"action"},
		},
	}
}

func computerUseToolDef() piruntime.ToolDef {
	return piruntime.ToolDef{
		Name:        "computer_use",
		Label:       "Computer Use",
		Description: "Control native desktop apps via embedded cua-driver (requires Computer Use enabled in Settings -> Agent Isolation). Use tool=\"list_tools\" to inspect available cua-driver tools, or invoke tools like list_apps, list_windows, launch_app, get_window_state, run_steps, click, type_text, verify_state, get_guide, check_permissions.",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"tool":      map[string]any{"type": "string", "description": "cua-driver tool name or \"list_tools\""},
				"arguments": map[string]any{"type": "object", "description": "Arguments passed to the cua-driver MCP tool"},
			},
			"required": []string{"tool"},
		},
	}
}
