package daemon

import (
	"fmt"
	"os"
	"strings"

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
	homeDir   string
	gateway   *clef.Gateway
	authMgr   *auth.Manager
	trust     *auth.TrustAuthority
	bus       *bus.EventBus
	projMgr   *projects.Manager
	sessStore *sessionlog.Store
}

func Open(solirHome string) (*Runtime, error) {
	home := strings.TrimSpace(solirHome)
	if home == "" {
		return nil, fmt.Errorf("solir home directory is required")
	}
	userHome, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("resolve user home: %w", err)
	}
	authMgr, err := auth.Open(home)
	if err != nil {
		return nil, fmt.Errorf("open auth manager: %w", err)
	}
	trust, err := auth.OpenTrustAuthority(home)
	if err != nil {
		return nil, fmt.Errorf("open trust authority: %w", err)
	}
	sessStore, err := sessionlog.Open(home)
	if err != nil {
		return nil, fmt.Errorf("open session store: %w", err)
	}
	eb := bus.NewEventBus(512)
	policy, err := sandbox.OpenPolicyStore(home, userHome)
	if err != nil {
		if closeErr := sessStore.Close(); closeErr != nil {
			return nil, fmt.Errorf("open sandbox policy: %w (close session store: %w)", err, closeErr)
		}
		return nil, fmt.Errorf("open sandbox policy: %w", err)
	}
	toolMgr, err := tools.OpenManager(home, userHome, policy)
	if err != nil {
		if closeErr := sessStore.Close(); closeErr != nil {
			return nil, fmt.Errorf("open tool manager: %w (close session store: %w)", err, closeErr)
		}
		return nil, fmt.Errorf("open tool manager: %w", err)
	}
	projMgr := projects.NewManager(home, userHome, nil)
	browserMgr := localbrowser.NewManager(home, userHome)
	projMgr.SetBrowserManager(browserMgr)
	cuaMgr := computeruse.NewManager()
	cuaMgr.SetEnabled(policy.Snapshot().ComputerUse.Enabled)
	projMgr.SetComputerUseManager(cuaMgr)
	runCoord := supervisor.NewRunCoordinator(eb, sessStore)

	gw, err := clef.NewGateway(clef.GatewayConfig{
		SolirHome:   home,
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
		homeDir:   home,
		gateway:   gw,
		authMgr:   authMgr,
		trust:     trust,
		bus:       eb,
		projMgr:   projMgr,
		sessStore: sessStore,
	}, nil
}

func (r *Runtime) HomeDir() string { return r.homeDir }

func (r *Runtime) Gateway() *clef.Gateway { return r.gateway }

func (r *Runtime) Auth() *auth.Manager { return r.authMgr }

func (r *Runtime) Trust() *auth.TrustAuthority { return r.trust }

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
