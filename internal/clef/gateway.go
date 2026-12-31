package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/automations"
	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	"github.com/SkyMythos-ai/skybot/internal/clef/credentials"
	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/clef/rejoin"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/remote"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/supervisor"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

// GatewayConfig bundles all domain dependencies injected into ClefGateway.
type GatewayConfig struct {
	SolirHome           string
	UserHome            string
	Trust               *auth.TrustAuthority
	Bus                 *bus.EventBus
	Sessions            *sessionlog.Store
	Policy              *sandbox.PolicyStore
	Driver              sandbox.Driver
	Tools               *tools.Manager
	Loop                *supervisor.SessionLoop
	PersistHostSecrets  func(set map[string]string, deleteKeys []string)
	ConnectorHTTPClient *http.Client
}

type sessionActivity struct {
	finishingOK   bool
	coordination  *coordinationGrant
	prediction    *sessionPrediction
	goal          *goalPermit
	resumeScope   string
	native        *sessionlog.NativeThread
	nativeScope   [32]byte
	effort        string
	cancel        context.CancelFunc
	tool          string
	model         string
	acceptedSeq   int64
	runID         string
	status        string
	lastOutput    string
	artifacts     []string
	memoryUpdated bool
}

// Gateway is the single unified Clef Protobuf control plane for all 5 platforms.
type Gateway struct {
	computerUse       ComputerUseEndpoint
	projects          *projects.Manager
	cfg               GatewayConfig
	proxy             *sandbox.NetworkProxy
	relay             *sandbox.ToolRelay
	pty               *sandbox.PTYManager
	terminalSourcesMu sync.Mutex
	navigation        *navigationHost
	viewerMu          sync.Mutex
	activeViewers     int
	trustLedger       *auth.TrustLedger
	guardian          *auth.Guardian
	orch              *orchestration.Store
	adapters          *adapters.Router
	hooksEngine       *hooks.Engine
	autoScheduler     *automations.Scheduler
	pluginsReg        *plugins.Registry
	pluginMgr         *plugins.RuntimeManager
	bridgeIndex       *bridgeindex.Store
	sshManager        *remote.Manager
	scrubber          *SecretScrubber
	secrets           *RuntimeSecretStore
	idem              responseCache
	handlers          map[clefpb.ClefOp]opHandler

	createMu           sync.Mutex
	admissions         sync.Map
	prWrites           sync.Mutex
	followUps          [64]sync.Mutex
	workspaceWriters   orchestration.WorkspaceWriters
	turnModes          sync.Map
	dispatchGrants     sync.Map
	worktreeMu         sync.Mutex
	stateMu            sync.RWMutex
	persistMu          sync.Mutex
	permissionMode     clefpb.PermissionMode
	locale             string
	localePrefSeq      int64
	projectsMeta       map[string]*clefpb.Project
	sessionsMeta       map[string]*clefpb.Session
	sessionCheckpoints map[string][]persistedCheckpoint
	profiles           map[string]*clefpb.AgentProfile
	automations        map[string]*clefpb.Automation
	approvals          map[string]*clefpb.ApprovalRecord
	maasProviders      models.Providers
	maasRouting        models.Routing
	decisions          decisionRuntime
	legacyIMChannels   []legacyIMChannelRecord
	streams            rejoin.Streams
	peers              rejoin.Peers[peerConn]
	reqSeq             atomic.Int64
	hostSecretsMu      sync.RWMutex
	persistHostSecrets func(set map[string]string, deleteKeys []string)

	connector           *connector.Manager
	remoteMu            sync.Mutex
	remoteConvBySession map[string]string
	sessionByRemoteConv map[string]string
	remoteSubs          map[string]string
	remoteCursorByConv  map[string]uint64

	baseCtx    context.Context
	baseCancel context.CancelFunc

	coordMu             sync.Mutex
	coordLn             net.Listener
	coordSrv            *http.Server
	coordSocketPath     string
	coordToken          string
	coordSessionTokens  map[string]struct{}
	coordBinaryOverride string

	runStateMu      sync.RWMutex
	sessionActivity map[string]sessionActivity

	verificationMu    sync.Mutex
	asyncMu           sync.Mutex
	ledger            orchestration.Ledger
	launchMu          sync.Mutex
	maxCoordWaves     int
	maxThreadsPerWave int
	asyncWG           rejoin.Work

	approvalWaiters rejoin.Waiters[approvalWaitResult]
	domainGates     projection.DomainGates

	sshPeers rejoin.SSHPeers

	toolExecHook func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error)
}

func NewGateway(cfg GatewayConfig) (*Gateway, error) {
	if strings.TrimSpace(cfg.SolirHome) == "" {
		return nil, fmt.Errorf("solir home is required")
	}
	if cfg.Driver == nil {
		cfg.Driver = sandbox.NewDefaultDriver()
	}
	if cfg.Loop == nil {
		cfg.Loop = supervisor.NewSessionLoop()
	}
	baseCtx, baseCancel := context.WithCancel(context.Background())
	g := &Gateway{
		cfg:                 cfg,
		orch:                orchestration.New(),
		scrubber:            NewSecretScrubber(),
		secrets:             NewRuntimeSecretStore(),
		handlers:            make(map[clefpb.ClefOp]opHandler),
		permissionMode:      clefpb.PermissionMode_PERMISSION_MODE_STANDARD,
		locale:              "en-US",
		projectsMeta:        make(map[string]*clefpb.Project),
		sessionsMeta:        make(map[string]*clefpb.Session),
		sessionCheckpoints:  make(map[string][]persistedCheckpoint),
		profiles:            defaultAgentProfiles(),
		automations:         make(map[string]*clefpb.Automation),
		approvals:           make(map[string]*clefpb.ApprovalRecord),
		maasProviders:       make(models.Providers),
		maasRouting:         models.DefaultRouting(),
		baseCtx:             baseCtx,
		navigation:          newNavigationHost(baseCtx, cfg),
		baseCancel:          baseCancel,
		sessionActivity:     make(map[string]sessionActivity),
		coordSessionTokens:  make(map[string]struct{}),
		ledger:              orchestration.NewLedger(),
		maxCoordWaves:       orchestration.DefaultWaves,
		maxThreadsPerWave:   orchestration.DefaultConcurrency,
		persistHostSecrets:  cfg.PersistHostSecrets,
		remoteConvBySession: make(map[string]string),
		sessionByRemoteConv: make(map[string]string),
		remoteSubs:          make(map[string]string),
		remoteCursorByConv:  make(map[string]uint64),
	}
	g.projects = projects.NewManager(cfg.SolirHome, g.resolveSessionDir)
	g.initConnectorManager()
	if err := g.loadPersistedState(); err != nil {
		g.stopRuntime()
		return nil, err
	}
	if err := g.initRuntimeSubsystems(); err != nil {
		g.stopRuntime()
		return nil, err
	}
	g.restoreLocalRuns()
	g.reconcilePersistedWavesOnStartup()
	g.registerAllHandlers()
	return g, nil
}

func (g *Gateway) initConnectorManager() {
	g.connector = connector.NewManager(connector.Config{
		UserHome:    g.cfg.UserHome,
		SandboxRoot: sandbox.DefaultSandboxRoot(g.cfg.UserHome),
		Driver:      g.cfg.Driver,
		HTTPClient:  g.cfg.ConnectorHTTPClient,
		GetSecret:   g.secrets.Get,
		PersistSecrets: func(set map[string]string, del []string) {
			g.PersistHostSecrets(set, del)
		},
		OnStateChanged: func() {
			g.savePersistedState()
			g.publishConnectorSync()
		},
		OnTunnelOnline: func(clusterID string) {
			if !g.asyncWG.Begin() {
				return
			}
			defer g.asyncWG.End()
			g.refreshRemoteCatalogOnOnline(clusterID)
		},
		OnRemoteEvent: func(clusterID string, ev connector.RemoteWorkspaceEvent) {
			if !g.asyncWG.Begin() {
				return
			}
			defer g.asyncWG.End()
			g.handleIncomingRemoteEvent(clusterID, ev)
		},
	})
}

func (g *Gateway) initRuntimeSubsystems() error {
	if err := g.initOrchestration(); err != nil {
		return err
	}
	if err := g.initExtensions(); err != nil {
		return err
	}
	if err := g.initRemote(); err != nil {
		return err
	}
	proxy, err := sandbox.StartNetworkProxy(g.cfg.Policy, g.handleDomainElevation)
	if err != nil {
		return err
	}
	g.proxy = proxy
	g.decisions.Executor = models.Executor{Client: models.DecisionClient(), Current: g.decisionCurrent, Key: g.secrets.Provider, BindContext: decisionContext}
	g.pty = sandbox.NewPTYManager(sandbox.PTYManagerConfig{
		Driver:           g.cfg.Driver,
		Policy:           g.cfg.Policy,
		UserHome:         g.cfg.UserHome,
		ProxyURL:         g.ProxyURL,
		ScrubBytes:       g.scrubber.ScrubBytes,
		SecretValues:     g.scrubber.SnapshotSecrets,
		OnOutput:         g.handlePTYOutput,
		OnExit:           g.handlePTYExit,
		WriteStdinPolicy: g.evaluateAgentPTYWriteStdin,
	})
	return nil
}

func (g *Gateway) stopRuntime() {
	if g.connector != nil {
		if err := g.connector.Close(); err != nil {
			slog.Debug("connector close error", "err", err)
		}
	}
	if g.baseCancel != nil {
		g.baseCancel()
	}
	g.stopPredictions()
	g.closeCoordinatorBridge()
	g.closeManagedResources()
	g.closeOrchestration()
	g.asyncWG.Wait()
}

func (g *Gateway) Close() error {
	g.stopRuntime()
	var firstErr error
	if g.proxy != nil {
		if err := g.proxy.Close(); err != nil {
			firstErr = err
		}
	}
	if g.cfg.Sessions != nil {
		if err := g.cfg.Sessions.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (g *Gateway) closeManagedResources() {
	if g.navigation != nil {
		g.navigation.pool.Stop("")
	}
	if g.pty != nil {
		if err := g.pty.Close(); err != nil {
			slog.Debug("pty close error", "err", err)
		}
	}
	if g.cfg.Loop != nil {
		g.cfg.Loop.Close()
	}
	g.sshPeers.Close()
	if g.sshManager != nil {
		if err := g.sshManager.Close(); err != nil {
			slog.Debug("ssh manager close error", "err", err)
		}
	}
	g.closeStageCSubsystems()
}

const (
	MaasSecretKeyPrefix     = credentials.MaasSecretKeyPrefix
	RelaySecretKeyPrefix    = credentials.RelaySecretKeyPrefix
	RelayTargetURLKeyPrefix = credentials.RelayTargetURLKeyPrefix
)

type SecretScrubber = credentials.SecretScrubber
type RuntimeSecretStore = credentials.RuntimeSecretStore

func NewSecretScrubber() *SecretScrubber {
	return credentials.NewSecretScrubber()
}

func NewRuntimeSecretStore() *RuntimeSecretStore {
	return credentials.NewRuntimeSecretStore()
}

func MaasSecretKey(providerID string) string {
	return credentials.MaasSecretKey(providerID)
}

// ApplyHostSecrets updates solird's RAM-only secret store and refreshes SecretScrubber masks.
func (g *Gateway) ApplyHostSecrets(set map[string]string, del []string) {
	g.decisions.commit.Lock()
	g.secrets.Apply(set, del)
	g.refreshScrubberSecrets()
	g.decisions.commit.Unlock()
	if g.connector != nil {
		g.connector.SyncSecretUpdated()
	}
	if g.pluginMgr != nil {
		g.pluginMgr.OnSecretsUpdated()
	}
}

func (g *Gateway) SetPersistHostSecrets(fn func(set map[string]string, deleteKeys []string)) {
	g.hostSecretsMu.Lock()
	g.persistHostSecrets = fn
	g.hostSecretsMu.Unlock()
}

func (g *Gateway) PersistHostSecrets(set map[string]string, del []string) {
	g.ApplyHostSecrets(set, del)
	g.hostSecretsMu.RLock()
	fn := g.persistHostSecrets
	g.hostSecretsMu.RUnlock()
	if fn != nil {
		fn(set, del)
	}
}

func (g *Gateway) RuntimeSecrets() map[string]string {
	return g.secrets.Snapshot()
}

func (g *Gateway) resolveMaasAPIKey(providerID string) string {
	val, ok := g.secrets.Get(MaasSecretKey(providerID))
	if !ok {
		return ""
	}
	return strings.TrimSpace(val)
}

// ProxyURL returns the loopback URL of the embedded sandbox NetworkProxy.
func (g *Gateway) ProxyURL() string {
	if g.proxy == nil {
		return ""
	}
	return g.proxy.URL()
}

func defaultAgentProfiles() map[string]*clefpb.AgentProfile {
	return map[string]*clefpb.AgentProfile{
		"profile-architect": {
			Id: "profile-architect", Name: "Principal Architect", Role: "Systems & Code Review",
			Description: "Designs clean modular systems and audits invariants.", DefaultToolId: "claude",
		},
		"profile-builder": {
			Id: "profile-builder", Name: "Full-Stack Builder", Role: "Implementation & Tests",
			Description: "Ships end-to-end changes inside isolated worktrees.", DefaultToolId: "codex",
		},
	}
}

var errRuntimeDraining = errors.New("runtime is restarting")

func (g *Gateway) TryDrainRuntime() bool {
	return g.asyncWG.TryDrain(func() bool { return g.runtimeRunsBusy() || g.runtimeApprovalsBusy() || g.runtimeTerminalsBusy() })
}

func (g *Gateway) runtimeRunsBusy() bool {
	reserved := false
	g.admissions.Range(func(_, _ any) bool {
		reserved = true
		return false
	})
	if reserved || !g.asyncMu.TryLock() {
		return true
	}
	defer g.asyncMu.Unlock()
	if len(g.ledger.ActiveWaves) != 0 || len(g.ledger.Pending) != 0 || !g.runStateMu.TryRLock() {
		return true
	}
	defer g.runStateMu.RUnlock()
	for _, activity := range g.sessionActivity {
		if activity.runID != "" || activity.status == sessionlog.RunRunning || activity.status == runWaitingApproval {
			return true
		}
	}
	return false
}

func (g *Gateway) runtimeApprovalsBusy() bool {
	if g.approvalWaiters.Busy() || !g.stateMu.TryRLock() {
		return true
	}
	defer g.stateMu.RUnlock()
	for _, approval := range g.approvals {
		if approval.GetStatus() == clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
			return true
		}
	}
	return false
}

func (g *Gateway) runtimeTerminalsBusy() bool {
	return g.sshPeers.TerminalsBusy() || g.pty != nil && len(g.pty.ListAllLocal("")) != 0
}
