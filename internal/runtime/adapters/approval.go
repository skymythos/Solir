package adapters

import (
	"path/filepath"
	"regexp"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters/internal/agentio"
)

const (
	workspaceRead    = "workspace_read"
	workspaceWrite   = "workspace_write"
	commandExecution = "command_execution"
)

type PermissionScope struct {
	ToolID, Mode, WorkspaceMode      string
	WorkDir, UserHome                string
	ReadOnlySourceDir                string
	AllowSourceRel                   func(string) bool
	Local, ReadOnly, DispatchGranted bool
}

type ApprovalAssessment struct {
	kind, target                        string
	protectedPath, destructive, allowed bool
}

func (a ApprovalAssessment) Kind() string        { return a.kind }
func (a ApprovalAssessment) Destructive() bool   { return a.destructive }
func (a ApprovalAssessment) ProtectedPath() bool { return a.protectedPath }

func (a ApprovalAssessment) Allows(kind, target string) bool {
	return a.allowed && a.kind == kind && a.target == target
}

func (p ApprovalPrompt) ActionKind() string {
	kind := strings.ToLower(strings.TrimSpace(p.Kind))
	switch kind {
	case "read", "search", workspaceRead:
		return workspaceRead
	case "file_change", "edit", "write", workspaceWrite:
		return workspaceWrite
	case "":
		return commandExecution
	default:
		return kind
	}
}

func (p ApprovalPrompt) destructive() bool {
	if p.Kind == "permissions" {
		return true
	}
	text := strings.ToLower(p.Target + " " + p.ImpactScope)
	return containsRisk(text, "rm -rf", "git push --force", "drop table", "delete", "deploy", "publish")
}

func (scope PermissionScope) Assess(p ApprovalPrompt) ApprovalAssessment {
	kind := p.ActionKind()
	a := ApprovalAssessment{kind: kind, target: p.Target, destructive: p.destructive()}
	if kind == workspaceRead || kind == workspaceWrite {
		a.protectedPath = agentio.ProtectedPath(strings.TrimSpace(p.Target), scope.UserHome) || agentio.ProtectedPath(p.VerifiedPath, scope.UserHome)
	}
	if a.protectedPath || a.destructive || !scope.Local || !SupportsRunPermission(scope.ToolID) || (scope.Mode != "auto" && scope.Mode != "full") {
		return a
	}
	a.allowed = scope.permits(kind, p)
	return a
}

func (scope PermissionScope) permits(kind string, p ApprovalPrompt) bool {
	if p.CoordinatorProject != "" {
		return scope.permitsDispatch(p)
	}
	if scope.ReadOnly || !filepath.IsAbs(scope.WorkDir) {
		return false
	}
	switch kind {
	case workspaceWrite:
		return scope.workspaceFile(p.VerifiedPath)
	case workspaceRead:
		return scope.workspaceFile(p.VerifiedPath) || scope.readOnlySourceFile(firstNonEmpty(p.VerifiedPath, p.Target))
	case "execute", commandExecution:
		return scope.Mode == "full" && p.VerifiedCommand && p.Target != "" && p.Kind != ""
	}
	return false
}

func (scope PermissionScope) readOnlySourceFile(path string) bool {
	if scope.ReadOnlySourceDir == "" || (scope.ToolID == "agy" && !filepath.IsAbs(path)) {
		return false
	}
	return agentio.ReadOnlySourceFile(scope.ReadOnlySourceDir, scope.UserHome, path, scope.AllowSourceRel)
}

func (scope PermissionScope) coordinatorScope() bool {
	if WritableWorkspaceMode(scope.WorkspaceMode) {
		return scope.WorkspaceMode == "workspace" && !scope.ReadOnly && filepath.IsAbs(scope.WorkDir)
	}
	return scope.ReadOnly
}

func (scope PermissionScope) permitsDispatch(p ApprovalPrompt) bool {
	if !scope.DispatchGranted || !scope.coordinatorScope() {
		return false
	}
	if scope.ToolID == "codex" {
		return p.Kind == "tool_execution" && p.Target == "solir_coordinator/project_dispatch_thread"
	}
	if scope.ToolID == "claude" {
		return p.Kind == "tool_execution" && p.Target == claudeDispatchTool
	}
	return scope.ToolID == "agy" && p.Kind == "execute"
}

func (scope PermissionScope) workspaceFile(path string) bool {
	if scope.ToolID == "agy" && !filepath.IsAbs(path) {
		return false
	}
	return agentio.WorkspaceFile(scope.WorkDir, scope.UserHome, path)
}

var codexAssetRegion = regexp.MustCompile(`^sdmntpr[a-z0-9-]+\.oaiusercontent\.com$`)

func BackgroundAssetRuntime(host string) string {
	switch {
	case codexAssetRegion.MatchString(host):
		return "codex"
	case host == "lh3.googleusercontent.com":
		return "agy"
	default:
		return ""
	}
}

var mergeTiming = regexp.MustCompile(`(?i)\b(before|after) merging([.!?,]|$)`)
var mergeAction = regexp.MustCompile(`(?i)\bmerg(e|es|ing)\b`)

func containsRisk(text string, markers ...string) bool {
	for _, marker := range markers {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

type TurnRisk struct {
	RequiresApproval, Critical bool
}

func AssessTurn(prompt string) TurnRisk {
	lower := strings.ToLower(prompt)
	return TurnRisk{
		RequiresApproval: mergeAction.MatchString(mergeTiming.ReplaceAllString(lower, "")) || containsRisk(lower, "deploy", "push", "delete", "rm -rf", "migrate", "release", "publish", "drop"),
		Critical:         containsRisk(lower, "rm -rf", "drop", "delete", "publish", "deploy", "secret", "key"),
	}
}
