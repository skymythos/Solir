package auth

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"
)

var destructiveCommandSubstrings = []struct {
	pattern string
	reason  string
}{
	{pattern: "rm -rf", reason: "recursive force deletion is a kernel redline"},
	{pattern: "rm -fr", reason: "recursive force deletion is a kernel redline"},
	{pattern: "chmod 777", reason: "world-writable chmod 777 is a kernel redline"},
	{pattern: "chmod -r 777", reason: "recursive world-writable chmod 777 is a kernel redline"},
	{pattern: "curl | sh", reason: "piped remote script execution is a kernel redline"},
	{pattern: "wget | sh", reason: "piped remote script execution is a kernel redline"},
	{pattern: "mkfs", reason: "filesystem formatting is a kernel redline"},
	{pattern: "dd if=", reason: "raw block write via dd is a kernel redline"},
	{pattern: "git push --force", reason: "force git push is a kernel redline"},
	{pattern: "git reset --hard", reason: "hard git reset is a kernel redline"},
}

func IsKernelRedline(in GuardianActionInput) (bool, string) {
	transport := strings.ToLower(strings.TrimSpace(in.Transport))
	if transport != "" && transport != "unix-socket" && transport != "named-pipe" {
		return true, fmt.Sprintf("non-local transport %q is a kernel redline", transport)
	}
	actionKind := strings.ToLower(strings.TrimSpace(in.ActionKind))
	if in.ProtectedPath || actionKind == "protected_path" {
		return true, "protected host path is a kernel redline"
	}
	if redline, reason := isRedlineActionKind(actionKind); redline {
		return true, reason
	}
	if in.Destructive {
		return true, "destructive action is a kernel redline"
	}
	return matchesDestructiveCommand(in.Command)
}

func (in GuardianActionInput) localDispatch() bool {
	return in.DelegatedDispatch && in.ActionKind == "execute" && (in.Transport == "unix-socket" || in.Transport == "named-pipe")
}

func classifyGuardianAction(
	in GuardianActionInput,
	policy GuardianPolicy,
) (string, GuardianDecisionKind, string, string) {
	if redline, reason := IsKernelRedline(in); redline {
		return "critical", GuardianEscalateHuman, "kernel_redline", reason
	}
	actionKind := strings.ToLower(strings.TrimSpace(in.ActionKind))
	if in.AgentMode == AgentAsk {
		return scopedDecision(in)
	}
	if in.localDispatch() {
		return "low", GuardianAllowLowRisk, "guardian", "local coordinator dispatch authorized for this run"
	}
	if in.AgentMode != "" {
		return scopedDecision(in)
	}
	return legacyDecision(actionKind, policy)
}

func legacyDecision(actionKind string, policy GuardianPolicy) (string, GuardianDecisionKind, string, string) {
	isWorkspaceOp := actionKind == "workspace_read" || actionKind == "workspace_write"
	if !policy.Enabled {
		risk := "high"
		if isWorkspaceOp {
			risk = "low"
		}
		return risk, GuardianEscalateHuman, "kernel_redline", "guardian disabled; escalating to human approval"
	}
	if actionKind == "workspace_read" && policy.AllowLowRiskWorkspaceReads {
		return "low", GuardianAllowLowRisk, "guardian", "guardian allowed low-risk workspace read"
	}
	if actionKind == "workspace_write" && policy.AllowLowRiskWorkspaceWrites {
		return "low", GuardianAllowLowRisk, "guardian", "guardian allowed low-risk workspace write"
	}
	if isWorkspaceOp {
		return "low", GuardianEscalateHuman, "guardian", "guardian policy disallows auto-approval for workspace action"
	}
	return "high", GuardianEscalateHuman, "guardian", "action outside guardian low-risk scope; escalating to human approval"
}

func isRedlineActionKind(actionKind string) (bool, string) {
	switch actionKind {
	case "network_egress":
		return true, "network egress is a kernel redline"
	case "network_elevation":
		return true, "network elevation is a kernel redline"
	case "pty_write_stdin":
		return true, "pty stdin write is a kernel redline"
	case "hook_exec":
		return true, "lifecycle hook execution is a kernel redline"
	case "plugin_update":
		return true, "plugin manifest update is a kernel redline"
	default:
		return false, ""
	}
}

func matchesDestructiveCommand(rawCmd string) (bool, string) {
	collapsed := strings.ToLower(strings.Join(strings.Fields(rawCmd), " "))
	if collapsed == "" {
		return false, ""
	}
	if strings.Contains(strings.ReplaceAll(collapsed, " ", ""), ":(){") {
		return true, "shell fork bomb pattern is a kernel redline"
	}
	if isSudoInvocation(collapsed) {
		return true, "privilege escalation via sudo is a kernel redline"
	}
	if isDownloadPipeToShell(collapsed) {
		return true, "piped remote script execution is a kernel redline"
	}
	if isForceGitPush(collapsed) {
		return true, "force git push is a kernel redline"
	}
	for _, rule := range destructiveCommandSubstrings {
		if strings.Contains(collapsed, rule.pattern) {
			return true, rule.reason
		}
	}
	return false, ""
}

func isSudoInvocation(collapsed string) bool {
	fields := strings.FieldsFunc(collapsed, func(r rune) bool {
		return strings.ContainsRune(" \t;&|()\n", r)
	})
	return slices.Contains(fields, "sudo")
}

func isDownloadPipeToShell(collapsed string) bool {
	if !strings.Contains(collapsed, "|") {
		return false
	}
	sawDownloader := false
	for seg := range strings.SplitSeq(collapsed, "|") {
		fields := strings.Fields(seg)
		if len(fields) == 0 {
			continue
		}
		if sawDownloader && invokesShellBinary(fields) {
			return true
		}
		if containsBaseWord(fields, "curl") || containsBaseWord(fields, "wget") {
			sawDownloader = true
		}
	}
	return false
}

func invokesShellBinary(fields []string) bool {
	cmd := filepath.Base(fields[0])
	if isShellBinaryName(cmd) {
		return true
	}
	if (cmd == "env" || cmd == "sudo") && len(fields) > 1 {
		return isShellBinaryName(filepath.Base(fields[1]))
	}
	return false
}

func isShellBinaryName(name string) bool {
	switch name {
	case "sh", "bash", "zsh", "dash", "ash", "ksh":
		return true
	default:
		return false
	}
}

func containsBaseWord(fields []string, target string) bool {
	for _, f := range fields {
		if filepath.Base(f) == target {
			return true
		}
	}
	return false
}

func isForceGitPush(collapsed string) bool {
	if !strings.Contains(collapsed, "git push") {
		return false
	}
	if strings.Contains(collapsed, "--force") {
		return true
	}
	for tok := range strings.FieldsSeq(collapsed) {
		if tok == "-f" {
			return true
		}
	}
	return false
}
