package projection

import (
	"encoding/json"
	"fmt"
	"strings"
)

type CoordinatorBridge struct {
	BinaryPath, SocketPath, ProjectID, SessionID, SystemPrompt string
	IsMainChat, IsGeneralChat                                  bool
	PluginTools                                                []BridgePlugin
}

type BridgePlugin struct {
	Name, Description string
	Parameters        map[string]any
}

func coordinatorToolsPromptList(isMainChat, isGeneralChat bool, pluginTools []BridgePlugin) string {
	var b strings.Builder
	if isMainChat {
		b.WriteString("- project_dispatch_thread: {\"thread_id\":\"...\",\"title\":\"...\",\"prompt\":\"...\",\"cli\":\"...\",\"model\":\"...\",\"effort\":\"...\",\"use_worktree\":false,\"wait\":false,\"wake_policy\":\"all_done\"}\n")
		b.WriteString("- project_list_threads: {}\n")
		b.WriteString("- project_inspect_thread: {\"thread_id\":\"...\"}\n")
		b.WriteString("- project_stop_thread: {\"thread_id\":\"...\"}\n")
		b.WriteString("- project_pty_list: {}\n")
		b.WriteString("- project_pty_write_stdin: {\"pty_session_id\":\"...\",\"input\":\"...\"}\n")
		b.WriteString("- tool_relay_request_grant: {\"target_url\":\"https://...\",\"secret_key_ref\":\"...\",\"header_name\":\"Authorization\",\"ttl_seconds\":600}\n")
	}
	if isMainChat || isGeneralChat {
		b.WriteString("- solir_list_employees: {}\n")
		b.WriteString("- solir_create_employee: {\"name\":\"...\",\"role\":\"...\",\"description\":\"...\",\"default_tool_id\":\"claude\",\"system_prompt\":\"...\"}\n")
		b.WriteString("- solir_delete_employee: {\"profile_id\":\"...\"}\n")
		b.WriteString("- solir_list_automations: {}\n")
		b.WriteString("- solir_create_automation: {\"name\":\"...\",\"prompt\":\"...\",\"project_id\":\"...\",\"tool_id\":\"claude\",\"schedule\":\"manual\",\"enabled\":true}\n")
		b.WriteString("- solir_run_automation: {\"automation_id\":\"...\"}\n")
	}
	if !isGeneralChat {
		b.WriteString("- project_memory_read: {}\n")
		b.WriteString("- project_memory_write: {\"content\":\"...\",\"mode\":\"append\"}\n")
		b.WriteString("- project_artifact_list: {} for outputs or {\"scope\":\"inputs\"} for read-only project copies\n")
		b.WriteString("- project_artifact_read: {\"scope\":\"inputs\",\"path\":\"...\",\"revision\":\"...\",\"offset\":0} using the listed revision\n")
		b.WriteString("- project_artifact_read: {\"path\":\"...\"}\n")
		b.WriteString("- project_artifact_write: {\"path\":\"...\",\"title\":\"...\",\"content\":\"...\"}\n")
	}
	b.WriteString("- ui_render_surface: {\"ndjson\":\"...\"}")
	for _, pt := range pluginTools {
		schemaRaw, err := json.Marshal(pt.Parameters)
		if err != nil || len(schemaRaw) == 0 {
			schemaRaw = []byte("{}")
		}
		fmt.Fprintf(&b, "\n- %s: %s (schema: %s)", pt.Name, pt.Description, string(schemaRaw))
	}
	return b.String()
}

func (cfg CoordinatorBridge) Prompt() string {
	dispatchRule := "Solir project knowledge tools ARE enabled in this session via your shell command bridge (SOLIR_COORDINATOR_TOKEN is already set in env); do NOT claim coordinator tools are missing."
	if cfg.IsGeneralChat {
		dispatchRule = fmt.Sprintf(
			"Solir Workspace Employee & Automation tools ARE enabled in this session via your shell command bridge (SOLIR_COORDINATOR_TOKEN is already set in env); NEVER claim coordinator tools are missing.\n"+
				"When the user asks to create or list employees or automations, run this shell command with --tool solir_create_employee or solir_create_automation:\n"+
				"%q coordinator-call --socket %q --project-id %q --session-id %q --tool solir_create_employee --input '{\"name\":\"...\",\"role\":\"...\"}'",
			cfg.BinaryPath,
			cfg.SocketPath,
			cfg.ProjectID,
			cfg.SessionID,
		)
	} else if cfg.IsMainChat {
		dispatchRule = fmt.Sprintf(
			"Solir Project Coordinator tools ARE enabled in this session via your shell command bridge (SOLIR_COORDINATOR_TOKEN is already set in env); NEVER claim coordinator tools are missing.\n"+
				"Proactively run this shell command with --tool project_dispatch_thread whenever a task requires multi-file/whole-repo analysis, architecture or code review, deep debugging (use_worktree=false), or ANY code modification, refactoring, testing, or build (use_worktree=true). Include \"thread_id\":\"<existing_id>\" when routing a related follow-up back into an existing compatible thread instead of creating a duplicate. Do NOT wait for the user to mention \"thread\", NEVER attempt direct repository edits (repository access is strictly read-only in main chat), and NEVER fall back to internal subagents (invoke_subagent); customize optional \"cli\", \"model\", and \"effort\" for the task (no need to match the main chat's CLI/model), and keep wait=false (never sleep or poll; Solir wakes you automatically when the thread finishes):\n"+
				"%q coordinator-call --socket %q --project-id %q --session-id %q --tool project_dispatch_thread --input '{\"title\":\"...\",\"prompt\":\"...\",\"cli\":\"...\",\"model\":\"...\",\"use_worktree\":false,\"wait\":false}'",
			cfg.BinaryPath,
			cfg.SocketPath,
			cfg.ProjectID,
			cfg.SessionID,
		)
	}
	return fmt.Sprintf(
		"%s\n\nSolir Project Coordinator Bridge:\n%s\nGeneral CLI bridge invocation:\n"+
			"%q coordinator-call --socket %q --project-id %q --session-id %q --tool <tool_name> --input '<json>'\n"+
			"Available <tool_name> values:\n%s",
		cfg.SystemPrompt,
		dispatchRule,
		cfg.BinaryPath,
		cfg.SocketPath,
		cfg.ProjectID,
		cfg.SessionID,
		coordinatorToolsPromptList(cfg.IsMainChat, cfg.IsGeneralChat, cfg.PluginTools),
	)
}
