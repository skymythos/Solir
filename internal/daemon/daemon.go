package daemon

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/SkyMythos-ai/skybot/internal/auth"
	"github.com/SkyMythos-ai/skybot/internal/bus"
	"github.com/SkyMythos-ai/skybot/internal/clef"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const Version = "v2.0.0-clef"

func ResolveHome() (string, error) {
	if env := os.Getenv("SOLIR_HOME"); env != "" {
		return env, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".solir"), nil
}

func SocketPath(home string) string {
	return filepath.Join(home, "run", "solird.sock")
}

type Runtime struct {
	*clef.Gateway
	Trust *auth.TrustAuthority
	Bus   *bus.EventBus
}

func Open(solirHome string) (*Runtime, error) {
	userHome, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("resolve user home: %w", err)
	}
	trust, err := auth.OpenTrustAuthority(solirHome)
	if err != nil {
		return nil, fmt.Errorf("open trust authority: %w", err)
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
	sessStore, err := sessionlog.Open(solirHome)
	if err != nil {
		return nil, fmt.Errorf("open session store: %w", err)
	}
	gw, err := clef.NewGateway(clef.GatewayConfig{
		SolirHome: solirHome,
		UserHome:  userHome,
		Trust:     trust,
		Bus:       eb,
		Sessions:  sessStore,
		Policy:    policy,
		Tools:     toolMgr,
	})
	if err != nil {
		if closeErr := sessStore.Close(); closeErr != nil {
			return nil, fmt.Errorf("create clef gateway: %w (close session store: %w)", err, closeErr)
		}
		return nil, fmt.Errorf("create clef gateway: %w", err)
	}
	return &Runtime{Gateway: gw, Trust: trust, Bus: eb}, nil
}
