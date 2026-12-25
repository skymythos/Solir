package clef

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/automations"
	"github.com/SkyMythos-ai/skybot/internal/bridgeindex"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clefclient"
	"github.com/SkyMythos-ai/skybot/internal/connector"
	"github.com/SkyMythos-ai/skybot/internal/hooks"
	"github.com/SkyMythos-ai/skybot/internal/maas"
	"github.com/SkyMythos-ai/skybot/internal/plugins"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/remote"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/supervisor"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

type opHandler func(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error)

type peerConn struct {
	peer             PeerContext
	writer           io.Writer
	writeMu          sync.Mutex
	pendingMu        sync.Mutex
	pendingRPC       map[string]chan *clefpb.RpcResponse
	viewerReceipts   map[string]viewerReceipt
	cancelledQueries []string
}

func (c *peerConn) sendFrame(kind bus.FrameKind, payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return bus.EncodeFrame(c.writer, kind, payload)
}

func (c *peerConn) sendProto(kind bus.FrameKind, msg proto.Message) error {
	raw, err := proto.Marshal(msg)
	if err != nil {
		return err
	}
	return c.sendFrame(kind, raw)
}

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
	orch              *OrchestrationStore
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
	turnModes          sync.Map
	dispatchPeers      sync.Map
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
	maasProviders      map[string]*maas.MaasProvider
	maasRouting        map[string]maas.CLIRoutingConfig
	legacyIMChannels   []legacyIMChannelRecord
	peersMu            sync.RWMutex
	peers              map[*peerConn]struct{}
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
	activeWaves       map[string]*persistedCoordinationWave
	pendingWakeups    map[string][]persistedPendingWakeup
	waveDepthByParent map[string]int
	maxCoordWaves     int
	maxThreadsPerWave int
	asyncWG           sync.WaitGroup

	approvalWaitersMu sync.Mutex
	approvalWaiters   map[string]chan approvalWaitResult

	sshClientsMu sync.Mutex
	sshClients   map[string]*clefclient.Client
	sshPtyHosts  map[string]string

	toolExecHook func(context.Context, *clefpb.SendPromptRequest) (parsedCLIOutput, error)
}

type approvalWaitResult struct {
	reply *clefpb.ApprovalReply
	stamp string
	err   error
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
		orch:                NewOrchestrationStore(),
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
		maasProviders:       make(map[string]*maas.MaasProvider),
		maasRouting:         defaultMaasRouting(),
		peers:               make(map[*peerConn]struct{}),
		baseCtx:             baseCtx,
		navigation:          newNavigationHost(baseCtx, cfg),
		baseCancel:          baseCancel,
		sessionActivity:     make(map[string]sessionActivity),
		coordSessionTokens:  make(map[string]struct{}),
		activeWaves:         make(map[string]*persistedCoordinationWave),
		pendingWakeups:      make(map[string][]persistedPendingWakeup),
		waveDepthByParent:   make(map[string]int),
		maxCoordWaves:       defaultMaxAutonomousWaves,
		maxThreadsPerWave:   defaultMaxThreadsPerWave,
		persistHostSecrets:  cfg.PersistHostSecrets,
		remoteConvBySession: make(map[string]string),
		sessionByRemoteConv: make(map[string]string),
		remoteSubs:          make(map[string]string),
		remoteCursorByConv:  make(map[string]uint64),
		approvalWaiters:     make(map[string]chan approvalWaitResult),
		sshClients:          make(map[string]*clefclient.Client),
		sshPtyHosts:         make(map[string]string),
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
			g.refreshRemoteCatalogOnOnline(clusterID)
		},
		OnRemoteEvent: func(clusterID string, ev connector.RemoteWorkspaceEvent) {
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
	g.closeSSHClients()
	if g.sshManager != nil {
		if err := g.sshManager.Close(); err != nil {
			slog.Debug("ssh manager close error", "err", err)
		}
	}
	g.closeStageCSubsystems()
}

// ApplyHostSecrets updates solird's RAM-only secret store and refreshes SecretScrubber masks.
// Invoked exclusively by the private Native Host -> solird stdin control stream.
func (g *Gateway) ApplyHostSecrets(set map[string]string, del []string) {
	g.secrets.Apply(set, del)
	g.refreshScrubberSecrets()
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
	g.secrets.Apply(set, del)
	g.refreshScrubberSecrets()
	if g.connector != nil {
		g.connector.SyncSecretUpdated()
	}
	if g.pluginMgr != nil {
		g.pluginMgr.OnSecretsUpdated()
	}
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

// ServeStream runs the full-duplex Clef binary frame loop on any native io.ReadWriter (UDS, Named Pipe, Iroh).
func (g *Gateway) ServeStream(ctx context.Context, rw io.ReadWriter, peer PeerContext) error {
	if peer.DevicePubKeyHex != "" && g.cfg.Trust != nil {
		if err := g.cfg.Trust.RegisterTrustedDeviceKey(peer.DevicePubKeyHex, peer.Principal.Name); err != nil {
			slog.Debug("clef peer key registration skipped", "err", err)
		}
	}
	conn := &peerConn{
		peer:       peer,
		writer:     rw,
		pendingRPC: make(map[string]chan *clefpb.RpcResponse),
	}
	g.addPeer(conn)
	defer g.removePeer(conn)

	subCtx, cancelSub := context.WithCancel(ctx)
	var wg sync.WaitGroup
	defer wg.Wait()
	defer cancelSub()

	wg.Go(func() {
		g.forwardBusEvents(subCtx, conn)
	})

	const maxConcurrentHandlers = 32
	sem := make(chan struct{}, maxConcurrentHandlers)

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		kind, payload, err := bus.DecodeFrame(rw)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		g.dispatchInboundFrame(subCtx, conn, kind, payload, &wg, sem)
	}
}

func (g *Gateway) dispatchInboundFrame(
	ctx context.Context,
	conn *peerConn,
	kind bus.FrameKind,
	payload []byte,
	wg *sync.WaitGroup,
	sem chan struct{},
) {
	switch kind {
	case bus.FrameKindHeartbeat:
		g.trySendFrame(conn, bus.FrameKindHeartbeat, nil)
	case bus.FrameKindRPCReq:
		var req clefpb.RpcRequest
		if err := proto.Unmarshal(payload, &req); err != nil {
			return
		}
		g.spawnBounded(ctx, wg, sem, func() { g.handleClientRPC(ctx, conn, &req) })
	case bus.FrameKindRPCRes:
		var res clefpb.RpcResponse
		if err := proto.Unmarshal(payload, &res); err != nil {
			return
		}
		g.deliverReverseRPCResponse(conn, &res)
	case bus.FrameKindSyncHello:
		var hello clefpb.SyncHello
		if err := proto.Unmarshal(payload, &hello); err != nil {
			return
		}
		g.spawnBounded(ctx, wg, sem, func() { g.handleSyncHello(conn, &hello) })
	case bus.FrameKindPTYChunk:
		g.handleInboundPTYChunk(conn, payload)
	}
}

func (g *Gateway) spawnBounded(ctx context.Context, wg *sync.WaitGroup, sem chan struct{}, fn func()) {
	select {
	case sem <- struct{}{}:
	case <-ctx.Done():
		return
	}
	wg.Go(func() {
		defer func() { <-sem }()
		fn()
	})
}

func (g *Gateway) trySendFrame(conn *peerConn, kind bus.FrameKind, payload []byte) {
	if err := conn.sendFrame(kind, payload); err != nil {
		slog.Debug("clef send frame failed", "kind", kind, "err", err)
	}
}

func (g *Gateway) trySendProto(conn *peerConn, kind bus.FrameKind, msg proto.Message) {
	if err := conn.sendProto(kind, msg); err != nil {
		slog.Debug("clef send proto failed", "kind", kind, "err", err)
	}
}

func (g *Gateway) sendRPCError(conn *peerConn, reqID string, rpcErr *clefpb.RpcError) {
	scrubbed := g.scrubber.ScrubProto(rpcErrResp(reqID, rpcErr))
	g.trySendProto(conn, bus.FrameKindRPCRes, scrubbed)
}

func responseCacheKey(peer PeerContext, req *clefpb.RpcRequest) string {
	key := strings.TrimSpace(req.GetIdempotencyKey())
	if key == "" {
		return ""
	}
	return fmt.Sprintf("%q/%q/%q/%d/%x/%q", peer.Transport, peer.Principal.DeviceID, peer.DevicePubKeyHex, req.GetOp(), sha256.Sum256(req.GetPayload()), key)
}

func (g *Gateway) handleClientRPC(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) {
	if code, reason, i18nKey, allowed := AuthorizeOp(conn.peer, req.GetOp()); !allowed {
		g.sendRPCError(conn, req.GetReqId(), newRpcError(code, reason, i18nKey, req.GetOp().String(), opMetadata(req.GetOp())))
		return
	}
	if !threadOperationEnabled(conn.peer, req.GetOp()) {
		g.sendRPCError(conn, req.GetReqId(), newRpcError(clefpb.StatusCode_STATUS_CODE_PERMISSION_DENIED, "WORKSPACE_PROTECTED", "err.unsupported_op", req.GetOp().String(), opMetadata(req.GetOp())))
		return
	}
	cacheKey := responseCacheKey(conn.peer, req)
	if cached, ok := g.idem.get(cacheKey); ok {
		g.trySendProto(conn, bus.FrameKindRPCRes, &clefpb.RpcResponse{
			ReqId:   req.GetReqId(),
			Ok:      true,
			Payload: cached,
		})
		return
	}
	handler, ok := g.handlers[req.GetOp()]
	if !ok {
		g.sendRPCError(conn, req.GetReqId(), newRpcError(
			clefpb.StatusCode_STATUS_CODE_UNIMPLEMENTED,
			"UNSUPPORTED_OP",
			"err.unsupported_op",
			req.GetOp().String(),
			opMetadata(req.GetOp()),
		))
		return
	}
	msg, err := handler(ctx, conn, req)
	if err != nil {
		g.sendRPCError(conn, req.GetReqId(), classifyHandlerError(req.GetOp(), err))
		return
	}
	var outBytes []byte
	if msg != nil {
		scrubbed := g.scrubber.ScrubProto(msg)
		outBytes, err = proto.Marshal(scrubbed)
		if err != nil {
			g.sendRPCError(conn, req.GetReqId(), newRpcError(
				clefpb.StatusCode_STATUS_CODE_INTERNAL,
				"ENCODE_ERROR",
				"err.encode",
				err.Error(),
				opMetadata(req.GetOp()),
			))
			return
		}
	}
	if receipt, ok := msg.(*clefpb.SendPromptResponse); !ok || receipt.GetRun() == nil || g.sshHostForSession(receipt.GetRun().GetSessionId()) != "" {
		g.idem.put(cacheKey, outBytes)
	}
	g.trySendProto(conn, bus.FrameKindRPCRes, &clefpb.RpcResponse{
		ReqId:   req.GetReqId(),
		Ok:      true,
		Payload: outBytes,
	})
}

func (g *Gateway) checkApprovalPermissionHook(ctx context.Context, req *clefpb.ApprovalRequest) error {
	if hasPermissionHookDispatched(ctx) || req == nil {
		return nil
	}
	matchTarget := fallbackStr(req.GetTargetResource(), req.GetKind().String())
	blocked, reason := g.dispatchHook(
		ctx,
		req.GetProjectId(),
		req.GetSessionId(),
		clefpb.HookEventKind_HOOK_EVENT_KIND_PERMISSION_REQUEST,
		matchTarget,
		map[string]any{
			"approvalId":     req.GetApprovalId(),
			"runId":          req.GetRunId(),
			"kind":           req.GetKind().String(),
			"riskLevel":      req.GetRiskLevel().String(),
			"targetResource": req.GetTargetResource(),
			"impactScope":    req.GetImpactScope(),
		},
	)
	if blocked {
		return fmt.Errorf("approval rejected: %s", reason)
	}
	return nil
}

func (g *Gateway) registerApprovalWaiter(approvalID string) chan approvalWaitResult {
	ch := make(chan approvalWaitResult, 1)
	g.approvalWaitersMu.Lock()
	if g.approvalWaiters == nil {
		g.approvalWaiters = make(map[string]chan approvalWaitResult)
	}
	g.approvalWaiters[approvalID] = ch
	g.approvalWaitersMu.Unlock()
	return ch
}

func (g *Gateway) removeApprovalWaiter(approvalID string) {
	g.approvalWaitersMu.Lock()
	delete(g.approvalWaiters, approvalID)
	g.approvalWaitersMu.Unlock()
}

func (g *Gateway) deliverApprovalWaiter(approvalID string, res approvalWaitResult) bool {
	g.approvalWaitersMu.Lock()
	ch, ok := g.approvalWaiters[approvalID]
	if ok {
		delete(g.approvalWaiters, approvalID)
	}
	g.approvalWaitersMu.Unlock()
	if !ok {
		return false
	}
	select {
	case ch <- res:
	default:
	}
	return true
}

func (g *Gateway) hasInteractiveIMApprovalPlugin() bool {
	if g.pluginMgr == nil {
		return false
	}
	return slices.ContainsFunc([]string{"solir.feishu", "solir.slack", "solir.dingtalk"}, g.pluginMgr.PluginAllowsNonRedlineApproval)
}

func (g *Gateway) RequestApproval(
	ctx context.Context,
	conn *peerConn,
	req *clefpb.ApprovalRequest,
) (*clefpb.ApprovalReply, string, error) {
	return g.requestApproval(ctx, conn, req, "", "")
}

func (g *Gateway) requestApproval(ctx context.Context, conn *peerConn, req *clefpb.ApprovalRequest, runtime, operation string, scope ...string) (*clefpb.ApprovalReply, string, error) {
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	if err := g.checkApprovalPermissionHook(ctx, req); err != nil {
		return nil, "", err
	}
	if conn == nil {
		conn = g.anyActivePeer()
	}
	if conn == nil && (isApprovalRequestRedline(req) || !g.hasInteractiveIMApprovalPlugin()) {
		return nil, "", errors.New("no active client connected to authorize approval")
	}
	if g.cfg.Trust == nil {
		return nil, "", errors.New("trust authority not initialized")
	}
	var rule auth.TrustLedgerEntry
	if run, ok := ctx.Value(agentRunKey{}).(agentRun); !ok || run.mode != auth.AgentAsk {
		rule = g.approvalRule(conn, req, runtime, operation, scope)
	}
	req.AllowRememberForProject = rule.ID != ""
	if conn != nil && rule.Status == auth.TrustStatusTrusted {
		scope := clefpb.GrantScope_GRANT_SCOPE_PROJECT
		g.recordApproval(buildApprovalRecord(req, conn.peer.Transport, clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED, scope, ""))
		return &clefpb.ApprovalReply{ApprovalId: req.GetApprovalId(), GrantScope: scope}, "", nil
	}
	return g.issueApproval(ctx, conn, req, rule)
}

func (g *Gateway) issueApproval(ctx context.Context, conn *peerConn, req *clefpb.ApprovalRequest, rule auth.TrustLedgerEntry) (*clefpb.ApprovalReply, string, error) {
	nonce, exp, err := g.cfg.Trust.IssueNonce(3 * time.Minute)
	if err != nil {
		return nil, "", err
	}
	req.Nonce = nonce
	req.ExpiresAtUnix = exp.Unix()
	if req.ChallengeHash == "" {
		sum := sha256.Sum256([]byte(req.GetApprovalId() + "|" + req.GetTargetResource() + "|" + req.GetImpactScope() + "|" + rule.ID))
		req.ChallengeHash = hex.EncodeToString(sum[:])
	}

	channel := "im"
	if conn != nil {
		channel = conn.peer.Transport
	}
	waiterCh := g.registerApprovalWaiter(req.GetApprovalId())
	defer g.removeApprovalWaiter(req.GetApprovalId())

	g.recordApproval(buildApprovalRecord(req, channel, clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING, clefpb.GrantScope_GRANT_SCOPE_UNSPECIFIED, ""))
	g.notifyIMApprovalAsync(req)

	resolved := false
	defer func() {
		if !resolved {
			g.recordApproval(buildApprovalRecord(req, channel, clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED, clefpb.GrantScope_GRANT_SCOPE_DENY, ""))
		}
	}()
	approvalCtx, cancel := context.WithDeadline(ctx, exp)
	defer cancel()
	result := g.awaitApproval(approvalCtx, conn, req, waiterCh)
	reply, stamp, err := result.reply, result.stamp, result.err
	if err != nil {
		return nil, "", err
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		if _, err := g.trustLedger.SetTrust(rule.ID, rule.Kind, rule.SubjectPath, rule.ContentSHA256, true, rule.Capabilities); err != nil {
			return nil, "", err
		}
	}
	resolved = true
	status := approvalStatusForGrant(reply.GetGrantScope())
	g.recordApproval(buildApprovalRecord(req, channel, status, reply.GetGrantScope(), stamp))
	return reply, stamp, nil
}
func (g *Gateway) checkTurnApproval(ctx context.Context, req *clefpb.ApprovalRequest, replyBytes []byte) (*clefpb.ApprovalReply, string, error) {
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	var reply clefpb.ApprovalReply
	if err := proto.Unmarshal(replyBytes, &reply); err != nil {
		return nil, "", fmt.Errorf("invalid approval reply: %w", err)
	}
	scope := reply.GetGrantScope()
	allowed := scope == clefpb.GrantScope_GRANT_SCOPE_ONCE || scope == clefpb.GrantScope_GRANT_SCOPE_DENY || (req.GetAllowRememberForProject() && scope == clefpb.GrantScope_GRANT_SCOPE_PROJECT)
	if reply.GetApprovalId() != req.GetApprovalId() || !allowed {
		return nil, "", errors.New("approval must match the pending request and allowed scope")
	}
	stamp, err := g.cfg.Trust.VerifyAndStampApproval(
		reply.GetPublicKeyHex(),
		req.GetChallengeHash(),
		req.GetNonce(),
		grantScopeName(reply.GetGrantScope()),
		reply.GetSignatureHex(),
	)
	if err != nil {
		return nil, "", fmt.Errorf("INV-09 approval verification rejected: %w", err)
	}

	return &reply, stamp, nil
}

func approvalStatusForGrant(scope clefpb.GrantScope) clefpb.ApprovalStatus {
	if scope != clefpb.GrantScope_GRANT_SCOPE_DENY && scope != clefpb.GrantScope_GRANT_SCOPE_UNSPECIFIED {
		return clefpb.ApprovalStatus_APPROVAL_STATUS_APPROVED
	}
	return clefpb.ApprovalStatus_APPROVAL_STATUS_REJECTED
}

func buildApprovalRecord(
	req *clefpb.ApprovalRequest,
	channel string,
	status clefpb.ApprovalStatus,
	grantScope clefpb.GrantScope,
	stamp string,
) *clefpb.ApprovalRecord {
	return &clefpb.ApprovalRecord{
		ApprovalId:     req.GetApprovalId(),
		RunId:          req.GetRunId(),
		SessionId:      req.GetSessionId(),
		ProjectId:      req.GetProjectId(),
		Kind:           req.GetKind(),
		RiskLevel:      req.GetRiskLevel(),
		Title:          req.GetTargetResource(),
		Action:         req.GetTargetResource(),
		ImpactScope:    req.GetImpactScope(),
		Channel:        channel,
		Status:         status,
		GrantScope:     grantScope,
		ServerStampHex: stamp,
		CreatedAt:      time.Now().UTC().Format(time.RFC3339),
	}
}

func (g *Gateway) RequestUserInput(
	ctx context.Context,
	conn *peerConn,
	req *clefpb.UserInputRequest,
) (*clefpb.UserInputReply, error) {
	if conn == nil {
		conn = g.anyActivePeer()
	}
	if conn == nil {
		return nil, errors.New("no active client connected to answer user input request")
	}
	replyBytes, err := g.callClient(ctx, conn, clefpb.ClefOp_CLEF_OP_USER_INPUT_REQUEST, req)
	if err != nil {
		return nil, err
	}
	var reply clefpb.UserInputReply
	if err := proto.Unmarshal(replyBytes, &reply); err != nil {
		return nil, fmt.Errorf("invalid user input reply: %w", err)
	}
	return &reply, nil
}

func (g *Gateway) callClient(ctx context.Context, conn *peerConn, op clefpb.ClefOp, reqMsg proto.Message) ([]byte, error) {
	payload, err := proto.Marshal(reqMsg)
	if err != nil {
		return nil, err
	}
	reqID := fmt.Sprintf("kreq-%d", g.reqSeq.Add(1))
	ch := make(chan *clefpb.RpcResponse, 1)
	conn.pendingMu.Lock()
	conn.pendingRPC[reqID] = ch
	conn.pendingMu.Unlock()
	defer func() {
		conn.pendingMu.Lock()
		delete(conn.pendingRPC, reqID)
		conn.pendingMu.Unlock()
	}()

	if err := conn.sendProto(bus.FrameKindRPCReq, &clefpb.RpcRequest{
		ReqId:   reqID,
		Op:      op,
		Payload: payload,
	}); err != nil {
		return nil, err
	}
	select {
	case res := <-ch:
		if !res.GetOk() {
			return nil, newRemoteRPCError(res.GetError())
		}
		return res.GetPayload(), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (g *Gateway) deliverReverseRPCResponse(conn *peerConn, res *clefpb.RpcResponse) {
	conn.pendingMu.Lock()
	ch, ok := conn.pendingRPC[res.GetReqId()]
	conn.pendingMu.Unlock()
	if ok {
		select {
		case ch <- res:
		default:
		}
	}
}

func (g *Gateway) activeAntigravity(projectID string) bool {
	g.runStateMu.RLock()
	running := map[string]string{}
	for id, activity := range g.sessionActivity {
		if activity.runID != "" {
			running[id] = activity.tool
		}
	}
	g.runStateMu.RUnlock()
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	for id, tool := range running {
		sess := g.sessionsMeta[id]
		if fallbackStr(tool, sess.GetToolId()) == "agy" && (projectID == "" || sess.GetProjectId() == projectID) {
			return true
		}
	}
	return false
}

func (g *Gateway) handleDomainElevation(ctx context.Context, host, projectID string) (sandbox.GrantScope, error) {
	receipt, decision := g.evaluateGuardianDecision(auth.GuardianActionInput{
		ProjectID:      projectID,
		ActionKind:     "network_elevation",
		TargetResource: host,
		Transport:      peerTransportName(g.anyActivePeer()),
	})
	if decision == auth.GuardianDeny {
		return sandbox.ScopeDeny, fmt.Errorf("guardian denied outbound access to %s: %s", host, receipt.Rationale)
	}
	if host == "lh3.googleusercontent.com" && g.activeAntigravity(projectID) {
		return sandbox.ScopeDeny, nil
	}
	reply, _, err := g.requestApproval(ctx, nil, &clefpb.ApprovalRequest{
		ApprovalId:     fmt.Sprintf("ap-dom-%d", time.Now().UnixNano()),
		ProjectId:      projectID,
		Kind:           clefpb.ApprovalKind_APPROVAL_KIND_DOMAIN_ACCESS,
		RiskLevel:      clefpb.RiskLevel_RISK_LEVEL_CRITICAL,
		TargetResource: host,
		ImpactScope:    "Network access",
	}, "sandbox", "domain")
	if err != nil {
		return sandbox.ScopeDeny, err
	}
	if reply.GetGrantScope() == clefpb.GrantScope_GRANT_SCOPE_PROJECT {
		return sandbox.ScopeOnce, nil
	}
	return grantScopeFromPB(reply.GetGrantScope()), nil
}

func (g *Gateway) publishSync(topic clefpb.SyncTopic, op clefpb.SyncDeltaOp, sessionID string, msg proto.Message) {
	g.maybeDeliverIMSessionBlock(topic, op, sessionID, msg)
	if g.cfg.Bus == nil {
		return
	}
	scrubbed := g.scrubber.ScrubProto(msg)
	raw, err := proto.Marshal(scrubbed)
	if err != nil {
		return
	}
	g.cfg.Bus.PublishProtoSync(int32(topic), int32(op), sessionID, raw)
}

func (g *Gateway) forwardBusEvents(ctx context.Context, conn *peerConn) {
	if g.cfg.Bus == nil {
		return
	}
	ch, unsub := g.cfg.Bus.Subscribe()
	defer unsub()
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-ch:
			if len(ev.RawProto) == 0 {
				continue
			}
			delta := &clefpb.SyncDelta{
				Topic:           clefpb.SyncTopic(ev.Topic),
				Epoch:           ev.Epoch,
				Seq:             ev.Seq,
				Op:              clefpb.SyncDeltaOp(ev.DeltaOp),
				SessionId:       ev.SessionID,
				Payload:         ev.RawProto,
				TimestampUnixMs: ev.Timestamp.UnixMilli(),
			}
			g.trySendProto(conn, bus.FrameKindSyncDelta, delta)
		}
	}
}

func (g *Gateway) handleSyncHello(conn *peerConn, hello *clefpb.SyncHello) {
	if hello.GetDevicePublicKeyHex() != "" && g.cfg.Trust != nil {
		if err := g.cfg.Trust.RegisterTrustedDeviceKey(hello.GetDevicePublicKeyHex(), hello.GetClientPlatform()); err != nil {
			slog.Debug("sync hello key registration skipped", "err", err)
		}
	}
	if g.cfg.Bus == nil {
		return
	}
	for _, cursor := range hello.GetCursors() {
		g.syncCursor(conn, cursor)
	}
}

func (g *Gateway) syncCursor(conn *peerConn, cursor *clefpb.SyncCursor) {
	topic := cursor.GetTopic()
	replayed, ok := g.cfg.Bus.ReplayTopicSince(int32(topic), cursor.GetEpoch(), cursor.GetLastSeq())
	if ok {
		lastSeq := cursor.GetLastSeq()
		sent := 0
		for _, ev := range replayed {
			if len(ev.RawProto) == 0 {
				continue
			}
			g.trySendProto(conn, bus.FrameKindSyncDelta, &clefpb.SyncDelta{
				Topic:           clefpb.SyncTopic(ev.Topic),
				Epoch:           ev.Epoch,
				Seq:             ev.Seq,
				Op:              clefpb.SyncDeltaOp(ev.DeltaOp),
				SessionId:       ev.SessionID,
				Payload:         ev.RawProto,
				TimestampUnixMs: ev.Timestamp.UnixMilli(),
			})
			if ev.Seq > lastSeq {
				lastSeq = ev.Seq
			}
			sent++
		}
		g.sendReplayComplete(conn, topic, g.cfg.Bus.PublicationEpoch(), lastSeq, sent)
		return
	}
	snap, err := g.buildBootstrap()
	if err != nil {
		return
	}
	raw, mErr := proto.Marshal(g.scrubber.ScrubProto(snap))
	if mErr != nil {
		return
	}
	g.trySendProto(conn, bus.FrameKindSyncSnapshot, &clefpb.SyncSnapshot{
		Topic:   topic,
		Epoch:   g.cfg.Bus.PublicationEpoch(),
		Seq:     g.cfg.Bus.LatestTopicSeq(int32(topic)),
		Payload: raw,
	})
	if topic == clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION {
		g.replayPersistedSubagentsToConn(conn)
	}
}

func (g *Gateway) sendReplayComplete(conn *peerConn, topic clefpb.SyncTopic, epoch, lastSeq int64, count int) {
	payload, err := proto.Marshal(&clefpb.ReplayCompletePayload{
		Topic:         topic,
		Epoch:         epoch,
		LastSeq:       lastSeq,
		ReplayedCount: clampInt32(count),
	})
	if err != nil {
		return
	}
	g.trySendProto(conn, bus.FrameKindSyncDelta, &clefpb.SyncDelta{
		Topic:           topic,
		Epoch:           epoch,
		Seq:             lastSeq,
		Op:              clefpb.SyncDeltaOp_SYNC_DELTA_OP_REPLAY_COMPLETE,
		Payload:         payload,
		TimestampUnixMs: time.Now().UTC().UnixMilli(),
	})
}

func (g *Gateway) recordApproval(rec *clefpb.ApprovalRecord) {
	if rec == nil {
		return
	}
	g.stateMu.Lock()
	g.approvals[rec.GetApprovalId()] = rec
	g.stateMu.Unlock()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_APPROVALS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_APPROVAL_UPDATED, rec.GetSessionId(), rec)
	g.syncApprovalToSessionAndParent(rec)
}

func (g *Gateway) hasPendingApprovalForSessionLocked(sessionID string) bool {
	for _, ap := range g.approvals {
		if ap != nil && ap.GetSessionId() == sessionID && ap.GetStatus() == clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
			return true
		}
	}
	return false
}

func (g *Gateway) syncApprovalRunStatus(sessionID, runID string, status clefpb.ApprovalStatus, hasPending bool) {
	g.runStateMu.Lock()
	defer g.runStateMu.Unlock()
	a := g.sessionActivity[sessionID]
	if a.runID != runID || a.status == "stopping" || a.status == "finishing" || a.status == "unknown" {
		return
	}
	if status == clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING {
		a.status = "waiting_approval"
	}
	if !hasPending && a.status == "waiting_approval" {
		a.status = "running"
	}
	g.sessionActivity[sessionID] = a
}

func (g *Gateway) syncApprovalToSessionAndParent(rec *clefpb.ApprovalRecord) {
	sid := strings.TrimSpace(rec.GetSessionId())
	if sid == "" {
		return
	}
	g.stateMu.Lock()
	hasPending := g.hasPendingApprovalForSessionLocked(sid)
	var updated *clefpb.Session
	var parentID, childTitle string
	if orig := g.sessionsMeta[sid]; orig != nil {
		parentID = strings.TrimSpace(orig.GetParentSessionId())
		childTitle = fallbackStr(orig.GetTitle(), sid)
		if orig.GetPendingApproval() != hasPending {
			updated = proto.CloneOf(orig)
			updated.PendingApproval = hasPending
			updated.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			g.sessionsMeta[sid] = updated
		}
	}
	g.stateMu.Unlock()

	g.syncApprovalRunStatus(sid, rec.GetRunId(), rec.GetStatus(), hasPending)
	if updated != nil {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sid, g.sessionSnapshot(sid))
	}
	if rec.GetStatus() == clefpb.ApprovalStatus_APPROVAL_STATUS_PENDING && parentID != "" {
		scope := fallbackStr(rec.GetImpactScope(), rec.GetAction())
		notice := fmt.Sprintf("Thread %q (%s) requires approval: %s", childTitle, sid, scope)
		g.publishSystemNotice(parentID, "ap-"+rec.GetApprovalId(), notice, false)
	}
}

func (g *Gateway) addPeer(c *peerConn) {
	g.peersMu.Lock()
	g.peers[c] = struct{}{}
	g.peersMu.Unlock()
}

func (g *Gateway) removePeer(c *peerConn) {
	g.peersMu.Lock()
	delete(g.peers, c)
	g.peersMu.Unlock()
}

func (g *Gateway) anyActivePeer() *peerConn {
	g.peersMu.RLock()
	defer g.peersMu.RUnlock()
	for p := range g.peers {
		return p
	}
	return nil
}

func rpcErrResp(reqID string, rpcErr *clefpb.RpcError) *clefpb.RpcResponse {
	return &clefpb.RpcResponse{
		ReqId: reqID,
		Ok:    false,
		Error: rpcErr,
	}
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

func (g *Gateway) awaitApproval(approvalCtx context.Context, conn *peerConn, req *clefpb.ApprovalRequest, waiterCh <-chan approvalWaitResult) approvalWaitResult {
	clientCh := make(chan approvalWaitResult, 1)
	if conn != nil {
		go func() {
			raw, err := g.callClient(approvalCtx, conn, clefpb.ClefOp_CLEF_OP_APPROVAL_REQUEST, req)
			if err != nil {
				clientCh <- approvalWaitResult{err: err}
				return
			}
			reply, stamp, err := g.checkTurnApproval(approvalCtx, req, raw)
			clientCh <- approvalWaitResult{reply: reply, stamp: stamp, err: err}
		}()
	}
	var result approvalWaitResult
	select {
	case <-approvalCtx.Done():
		return approvalWaitResult{err: approvalCtx.Err()}
	case result = <-waiterCh:
	case result = <-clientCh:
	}
	return result
}
