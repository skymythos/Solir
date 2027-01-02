package projection

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/projection/internal/turnkey"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

type DomainGates = turnkey.DomainGates
type IsolationSpec = turnkey.IsolationSpec

func CheckCodexSandboxAuthReady(profileHome string, envOverlay map[string]string) (string, bool) {
	return turnkey.CheckCodexSandboxAuthReady(profileHome, envOverlay)
}

func IsResidentWorkerTool(toolID string) bool {
	return turnkey.IsResidentWorkerTool(toolID)
}

func EphemeralGrantForTool(toolID, runDir string, envOverlay map[string]string) string {
	return turnkey.EphemeralGrantForTool(toolID, runDir, envOverlay)
}

func WorkerHomeScope(envOverlay map[string]string) string {
	return turnkey.WorkerHomeScope(envOverlay)
}

func ComputeCodexIsolationKey(spec IsolationSpec) string {
	return turnkey.ComputeCodexIsolationKey(spec)
}

func ScopeAntigravityWorker(turn *adapters.TurnRequest, settingsPath, mcpPath, runDir, mode string, snap sandbox.PersistedPolicy) {
	if turn.ToolID != "agy" || mode == "" {
		return
	}
	if slices.ContainsFunc(snap.PathGrants, func(grant sandbox.PathGrant) bool { return grant.Scope == sandbox.ScopeOnce }) {
		return
	}
	if !emptyAgentConfig(turn, settingsPath, mcpPath, runDir) {
		return
	}
	spec := &turn.ExecSpecBase
	hasOnlyRunGrant := len(spec.Grants) == 1 && spec.Grants[0].Path == runDir
	if (!hasOnlyRunGrant && len(spec.Grants) != 0) || spec.CoordinatorSocket != "" || spec.ComputerUseSocket != "" {
		return
	}
	delete(turn.Env, "SOLIR_EPHEMERAL_RUN_DIR")
	spec.Grants = nil
	var identity []string
	if turn.WorkerScopeDir != "" && turn.ReadOnly {
		identity = []string{turn.WorkerScopeDir, turn.BinaryPath, spec.ProxyURL, spec.Layout.ProfileHome(spec.ProfileID)}
	} else {
		identity = []string{turn.SessionID, turn.BinaryPath, turn.PermissionMode, mode, fmt.Sprint(turn.ReadOnly), spec.ProxyURL, spec.Layout.ProfileHome(spec.ProfileID)}
	}
	key := sha256.Sum256(fmt.Appendf(nil, "%q:%#v", identity, snap.PathGrants))
	turn.WorkerIsolationKey = hex.EncodeToString(key[:])
}

func emptyAgentConfig(turn *adapters.TurnRequest, settingsPath, mcpPath, runDir string) bool {
	if settingsPath != "" || mcpPath != "" || len(turn.Attachments) > 0 || len(turn.ExtraArgs) > 0 {
		return false
	}
	if len(turn.EnvUnset) != 0 {
		return false
	}
	if len(turn.Env) == 0 {
		return true
	}
	return len(turn.Env) == 1 && turn.Env["SOLIR_EPHEMERAL_RUN_DIR"] == runDir
}

func MissingToolMessage(toolID string, listed []tools.ToolEntry) string {
	if strings.EqualFold(toolID, "agy") {
		for _, entry := range listed {
			if entry.ID == "agy" && entry.Source == tools.SourceDesktopBridge {
				return "Antigravity Desktop was detected, but Tier-1 ACP requires the sandboxed agy binary. Open Settings -> Safety & Isolation and click Install Sandboxed agy."
			}
		}
	}
	return fmt.Sprintf("Tool %q is not installed yet. Open Settings -> Safety & Isolation to enable host discovery or set a custom path.", toolID)
}
