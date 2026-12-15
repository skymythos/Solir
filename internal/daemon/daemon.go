package daemon

import (
	"fmt"
	"os"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	"github.com/SkyMythos-ai/skybot/internal/clef"
	"github.com/SkyMythos-ai/skybot/internal/computeruse"
	"github.com/SkyMythos-ai/skybot/internal/localbrowser"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/supervisor"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

type Runtime struct {
	eng       *supervisor.Engine
	gateway   *clef.Gateway
	authMgr   *auth.Manager
	trust     *auth.TrustAuthority
	bus       *bus.EventBus
	projMgr   *projects.Manager
	sessStore *sessionlog.Store
}

// Open wires all Solir control-plane subsystems into a single Clef Gateway.
func Open(eng *supervisor.Engine) (*Runtime, error) {
	userHome, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("resolve user home: %w", err)
	}
	solirHome := eng.HomeDir()
	authMgr, err := auth.Open(solirHome)
	if err != nil {
		return nil, fmt.Errorf("open auth manager: %w", err)
	}
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		return nil, fmt.Errorf("open trust authority: %w", err)
	}
	sessStore, err := sessionlog.Open(solirHome)
	if err != nil {
		return nil, fmt.Errorf("open session store: %w", err)
	}
	eb := bus.NewEventBus(512)
	policy, err := sandbox.OpenPolicyStore(solirHome, userHome)
	if err != nil {
		return nil, fmt.Errorf("open sandbox policy: %w", err)
	}
	toolMgr, err := tools.OpenManager(solirHome, userHome, policy)
	if err != nil {
		return nil, fmt.Errorf("open tool manager: %w", err)
	}
	projMgr := projects.NewManager(solirHome, userHome, nil)
	browserMgr := localbrowser.NewManager(solirHome, userHome)
	projMgr.SetBrowserManager(browserMgr)
	cuaMgr := computeruse.NewManager()
	cuaMgr.SetEnabled(policy.Snapshot().ComputerUse.Enabled)
	projMgr.SetComputerUseManager(cuaMgr)
	runCoord := supervisor.NewRunCoordinator(eb, sessStore)

	gw, err := clef.NewGateway(clef.GatewayConfig{
		SolirHome:   solirHome,
		UserHome:    userHome,
		Auth:        authMgr,
		Trust:       trust,
		Bus:         eb,
		Sessions:    sessStore,
		Policy:      policy,
		Tools:       toolMgr,
		Projects:    projMgr,
		Browser:     browserMgr,
		ComputerUse: cuaMgr,
		Runs:        runCoord,
	})
	if err != nil {
		if closeErr := sessStore.Close(); closeErr != nil {
			return nil, fmt.Errorf("create clef gateway: %w (close session store: %w)", err, closeErr)
		}
		return nil, fmt.Errorf("create clef gateway: %w", err)
	}
	projMgr.SetProjectDirProvider(gw.ProjectDir)

	return &Runtime{
		eng:       eng,
		gateway:   gw,
		authMgr:   authMgr,
		trust:     trust,
		bus:       eb,
		projMgr:   projMgr,
		sessStore: sessStore,
	}, nil
}

// Gateway returns the underlying Clef microkernel gateway for Unix socket / Named Pipe / Iroh listeners.
func (r *Runtime) Gateway() *clef.Gateway { return r.gateway }

// Auth returns the local Bearer & device pairing manager.
func (r *Runtime) Auth() *auth.Manager { return r.authMgr }

// Trust returns the Ed25519 trust authority.
func (r *Runtime) Trust() *auth.TrustAuthority { return r.trust }

// Bus returns the Clef causal event bus.
func (r *Runtime) Bus() *bus.EventBus { return r.bus }

func (r *Runtime) Close() error {
	var firstErr error
	if r.projMgr != nil {
		if err := r.projMgr.Close(); err != nil {
			firstErr = err
		}
	}
	if r.gateway != nil {
		if err := r.gateway.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if r.sessStore != nil {
		if err := r.sessStore.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}
