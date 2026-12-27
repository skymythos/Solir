package clef

import (
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type ComputerUseEndpoint struct {
	Active       bool   `json:"active"`
	SocketPath   string `json:"socketPath"`
	BinaryPath   string `json:"binaryPath"`
	HostBundleID string `json:"hostBundleId"`
}

func (g *Gateway) ApplyHostComputerUse(ep ComputerUseEndpoint) {
	ep.SocketPath = strings.TrimSpace(ep.SocketPath)
	ep.BinaryPath = strings.TrimSpace(ep.BinaryPath)
	ep.HostBundleID = strings.TrimSpace(ep.HostBundleID)
	if !ep.Active || ep.SocketPath == "" || ep.BinaryPath == "" {
		ep = ComputerUseEndpoint{}
	}
	g.stateMu.Lock()
	g.computerUse = ep
	g.stateMu.Unlock()
}

func (g *Gateway) prepareComputerUseForRun(req *clefpb.SendPromptRequest) (ComputerUseEndpoint, map[string]any) {
	if req == nil || req.GetWorkspaceMode() != "" {
		return ComputerUseEndpoint{}, nil
	}
	g.stateMu.RLock()
	ep := g.computerUse
	g.stateMu.RUnlock()
	if !ep.Active || g.cfg.Policy == nil || !g.cfg.Policy.Snapshot().ComputerUse.Enabled {
		return ComputerUseEndpoint{}, nil
	}
	args := []string{"mcp", "--embedded"}
	env := map[string]string{"CUA_DRIVER_EMBEDDED": "1", "CUA_DRIVER_PERMISSION_MODE": "standard"}
	if ep.HostBundleID != "" {
		args = append(args, "--host-bundle-id", ep.HostBundleID)
		env["CUA_DRIVER_HOST_BUNDLE_ID"] = ep.HostBundleID
	}
	return ep, map[string]any{"cua-driver": map[string]any{
		"command": ep.BinaryPath, "args": append(args, "--socket", ep.SocketPath), "env": env,
	}}
}
