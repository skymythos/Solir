package clef

import (
	"slices"
	"testing"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

func TestComputerUseRequiresHostEndpointAndLivePolicy(t *testing.T) {
	gw := openTestProjectGateway(t, t.TempDir(), t.TempDir())
	defer func() { _ = gw.Close() }()
	setEnabled := func(enabled bool) {
		t.Helper()
		if _, err := gw.cfg.Policy.SetComputerUse(enabled); err != nil {
			t.Fatal(err)
		}
	}
	assertInactive := func() {
		t.Helper()
		ep, servers := gw.prepareComputerUseForRun(&clefpb.SendPromptRequest{})
		if ep != (ComputerUseEndpoint{}) || servers != nil {
			t.Fatalf("inactive computer use must not expose a socket or config: %+v %+v", ep, servers)
		}
	}
	setEnabled(false)
	gw.ApplyHostComputerUse(ComputerUseEndpoint{
		Active: true, SocketPath: " /tmp/cua-demo.sock ", BinaryPath: " /usr/local/bin/cua-driver ", HostBundleID: " ai.solir.macos ",
	})
	assertInactive()
	setEnabled(true)
	for _, req := range []*clefpb.SendPromptRequest{nil, {WorkspaceMode: "discuss"}, {WorkspaceMode: "coordinate"}} {
		if ep, servers := gw.prepareComputerUseForRun(req); ep != (ComputerUseEndpoint{}) || servers != nil {
			t.Fatal("workspace exposed computer use")
		}
	}
	ep, servers := gw.prepareComputerUseForRun(&clefpb.SendPromptRequest{})
	if ep.SocketPath != "/tmp/cua-demo.sock" || ep.BinaryPath != "/usr/local/bin/cua-driver" || ep.HostBundleID != "ai.solir.macos" {
		t.Fatalf("invalid endpoint: %+v", ep)
	}
	cfg, ok := servers["cua-driver"].(map[string]any)
	if !ok || cfg["command"] != ep.BinaryPath {
		t.Fatalf("invalid MCP server: %v", servers)
	}
	args, _ := cfg["args"].([]string)
	env, _ := cfg["env"].(map[string]string)
	if !slices.Equal(args, []string{"mcp", "--embedded", "--host-bundle-id", ep.HostBundleID, "--socket", ep.SocketPath}) || env["CUA_DRIVER_PERMISSION_MODE"] != "standard" {
		t.Fatalf("invalid embedded MCP config: %v", cfg)
	}
	gw.ApplyHostComputerUse(ComputerUseEndpoint{Active: false, SocketPath: ep.SocketPath, BinaryPath: ep.BinaryPath})
	assertInactive()
	gw.ApplyHostComputerUse(ep)
	if active, tools := gw.prepareComputerUseForRun(&clefpb.SendPromptRequest{}); active != ep || tools == nil {
		t.Fatal("grant recheck did not restore the endpoint for a subsequent eligible run")
	}
	setEnabled(false)
	assertInactive()
	setEnabled(true)
	gw.ApplyHostComputerUse(ComputerUseEndpoint{Active: true, BinaryPath: "missing-socket"})
	assertInactive()
	gw.ApplyHostComputerUse(ComputerUseEndpoint{})
	assertInactive()
}
