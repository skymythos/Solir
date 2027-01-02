package adapters

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/mcpwire"
)

func PermissionRuntimes() []string {
	return []string{"codex", "claude", "agy"}
}

func SupportsRunPermission(tool string) bool {
	return slices.Contains(PermissionRuntimes(), tool)
}

type RunPermission struct {
	Mode, Target string
	Revision     uint32
}

func (p RunPermission) bound(tool string) bool {
	return p.Mode != "" && SupportsRunPermission(tool)
}

func (p RunPermission) ScopeWorker(turn *TurnRequest) {
	if !p.bound(turn.ToolID) {
		return
	}
	if turn.WorkerScopeDir != "" && turn.ReadOnly && turn.ExecSpecBase.ReadOnlyWorkDir && turn.WorkDir == turn.WorkerScopeDir && turn.coordinatorDir == "" {
		turn.WorkerIsolationKey += fmt.Sprintf("/ro/%s/%d/%q", p.Mode, p.Revision, turn.WorkerScopeDir)
		return
	}
	turn.WorkerIsolationKey += fmt.Sprintf("/%s/%s/%d/%q/%t", p.Mode, p.Target, p.Revision, turn.WorkDir, turn.ReadOnly)
	if turn.coordinatorDir != "" {
		turn.WorkerIsolationKey += "/workspace"
	}
}

func configureApprovalPolicy(turn *TurnRequest, mode string) {
	turn.PermissionMode = mode
	turn.ApprovalPolicy = "on-request"
	if mode == "strict" {
		turn.ApprovalPolicy = "untrusted"
	}
}

type WorkspaceScope struct {
	Mode              string
	BatchEdit         bool
	DelegatedWorktree string
}

func WritableWorkspaceMode(mode string) bool {
	return mode == "write" || mode == "workspace"
}

func (p RunPermission) Configure(turn *TurnRequest, hostMode string, scope WorkspaceScope) {
	p.configureWorkspace(turn, hostMode, WritableWorkspaceMode(scope.Mode))
	turn.coordinatorDir = ""
	if scope.Mode == "workspace" && !scope.BatchEdit && scope.DelegatedWorktree == "" && p.bound(turn.ToolID) && p.Target != "" &&
		(turn.PermissionMode == "auto" || turn.PermissionMode == "full") && turn.allowsWorkspaceWrite() && filepath.IsAbs(turn.WorkDir) {
		turn.coordinatorDir = turn.WorkDir
	}
	if turn.ToolID == "claude" {
		p.configureClaudeTools(turn, scope)
	}
}

func (p RunPermission) configureClaudeTools(turn *TurnRequest, scope WorkspaceScope) {
	var tools string
	switch scope.Mode {
	case "propose":
		tools = "Read,Glob,Grep"
	case "discuss":
	case "write":
		if !scope.BatchEdit {
			return
		}
		tools = "Read,Glob,Grep,Edit,Write"
		if p.Target != "" && (p.Mode == "auto" || p.Mode == "full") && turn.PermissionMode == p.Mode &&
			turn.allowsWorkspaceWrite() && filepath.IsAbs(scope.DelegatedWorktree) && scope.DelegatedWorktree == turn.WorkDir {
			tools += ",Bash"
		}
	default:
		return
	}
	turn.ExtraArgs = append(turn.ExtraArgs, "--tools", tools)
}

func (p RunPermission) configureWorkspace(turn *TurnRequest, hostMode string, writable bool) {
	turn.hostWorkspace = ""
	if !p.bound(turn.ToolID) {
		configureApprovalPolicy(turn, hostMode)
		return
	}
	mode := p.Mode
	if hostMode == "strict" || mode != "auto" && mode != "full" {
		mode = "strict"
	}
	configureApprovalPolicy(turn, mode)
	turn.SandboxMode = ""
	if !writable || !turn.allowsWorkspaceWrite() {
		turn.ReadOnly = true
		turn.ExecSpecBase.ReadOnlyWorkDir = true
		if turn.PermissionMode != "strict" {
			turn.PermissionMode = "standard"
		}
		return
	}
	if turn.ToolID != "codex" {
		return
	}
	turn.ApprovalPolicy = "untrusted"
	if turn.PermissionMode == "strict" {
		turn.SandboxMode = "read-only"
		return
	}
	turn.SandboxMode = "workspace-write"
	if p.Target != "" {
		turn.hostWorkspace = turn.WorkDir
	}
}

func (turn *TurnRequest) allowsWorkspaceWrite() bool {
	return !turn.ReadOnly && !turn.ExecSpecBase.ReadOnlyWorkDir && !strings.EqualFold(turn.CollaborationMode, "plan")
}

func (p *parsedTurnRequest) verifiesCommand(command, cwd string) bool {
	return filepath.IsAbs(p.workDir) && (cwd == "" || cwd == "." || cwd == p.workDir) &&
		command != "" && strings.TrimSpace(command) == command && !strings.ContainsAny(command, "\x00\n\r") && p.scrub(command) == command
}

func (p *parsedTurnRequest) singlePermissionPath(paths ...string) string {
	var path string
	for _, candidate := range paths {
		if candidate == "" {
			continue
		}
		if path != "" && path != candidate || candidate != strings.TrimSpace(candidate) || p.scrub(candidate) != candidate {
			return ""
		}
		path = candidate
	}
	return path
}

func (p *parsedTurnRequest) coordinatorProject() string {
	spec := p.execSpecBase
	if !p.readOnly && (p.coordinatorDir == "" || p.coordinatorDir != p.workDir || spec.ReadOnlyWorkDir) {
		return ""
	}
	if spec.CoordinatorBinary == "" || spec.CoordinatorSocket == "" || p.sessionID == "" {
		return ""
	}
	return mcpwire.CoordinatorProject(p.mcpServers, spec.CoordinatorBinary, spec.CoordinatorSocket, p.sessionID)
}
