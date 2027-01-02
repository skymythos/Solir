package orchestration

import (
	"slices"

	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
)

const (
	DispatchThreadTool = "project_dispatch_thread"
	ProposalTool       = "project_propose_thread"
)

func threadTools(task mcp.ToolDef, properties map[string]any) []mcp.ToolDef {
	task.Parameters = map[string]any{
		"type": "object", "required": []string{"prompt"}, "properties": properties,
	}
	return []mcp.ToolDef{
		task,
		{
			Name:        "project_list_threads",
			Label:       "List Project Threads",
			Description: "List active thread sessions for this project with live status and Git diff summary.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
			Annotations: mcp.ReadOnlyAnnotations(),
		},
		{
			Name:        "project_inspect_thread",
			Label:       "Inspect Thread Session",
			Description: "Inspect a thread session's live status, latest output, and worktree diff patch.",
			Parameters:  projection.ThreadParameters(),
			Annotations: mcp.ReadOnlyAnnotations(),
		},
	}
}

func WorkspaceDispatchTools() []mcp.ToolDef {
	properties := projection.ThreadAssignmentProperties()
	properties["use_worktree"] = map[string]any{"type": "boolean", "description": "Enable writes in the selected directory. Omit for read-only analysis. This does not create another checkout."}
	properties["wait"] = map[string]any{"type": "boolean", "enum": []bool{false}}
	tools := threadTools(mcp.ToolDef{Name: DispatchThreadTool, Label: "Dispatch workspace task", Description: "Start an asynchronous child in this conversation's selected directory. Use a compatible child thread_id to continue. Dispatch independent tasks together, then end your turn and wait for the completion notification.", Annotations: mcp.BoundedLocalAnnotations()}, properties)
	return append(tools, stopThreadTool())
}

func DispatchTools() []mcp.ToolDef {
	properties := projection.ThreadAssignmentProperties()
	properties["wait"] = map[string]any{"type": "boolean", "description": "Wait synchronously for thread completion before returning (default false; keep false so the coordinator responds immediately and is woken asynchronously on completion)"}
	properties["wake_policy"] = map[string]any{"type": "string", "enum": []string{"all_done", "failure_or_all_done", "each_done"}, "description": "Async wakeup policy when wait=false (default all_done; use each_done to wake per thread or failure_or_all_done for fast failure escalation)"}
	properties["wave_id"] = map[string]any{"type": "string", "description": "Optional wave identifier to group parallel async threads"}
	tools := threadTools(mcp.ToolDef{
		Name:        DispatchThreadTool,
		Label:       "Dispatch Thread Session",
		Description: "Create a child thread session (or continue an existing thread when thread_id is provided) under this project and launch a task asynchronously (non-blocking by default). Proactively dispatch without waiting for the user to mention \"thread\" whenever a task needs multi-file/repo-wide analysis, architecture explanation, code review, or deep investigation (use_worktree=false), as well as ALL code edits, refactors, or file-mutating tests/builds (use_worktree=true, since Main Chat is a read-only router). When a follow-up request shares the same topic, goal, or worktree as an existing compatible thread, pass its thread_id to continue in the same thread instead of spawning a duplicate. Child threads do NOT need to use the main chat's CLI or model: adaptively choose cli, model, and effort based on task complexity and capabilities from Available Thread Worker Runtimes. Keep use_worktree=false (default) for read-only analysis, code review, investigation, research, or Q&A; set use_worktree=true ONLY when the thread will modify repository files, run file-mutating commands/tests, or needs isolated Git branch changes. When dispatched thread(s) complete, Solir automatically wakes the Main Coordinator with their status, diff summary, artifacts, and output summary. Do not sleep or poll.",
		Annotations: mcp.BoundedLocalAnnotations(),
	}, properties)
	return append(tools, stopThreadTool())
}

func stopThreadTool() mcp.ToolDef {
	return mcp.ToolDef{
		Name:        "project_stop_thread",
		Label:       "Stop Thread Session",
		Description: "Stop a running thread session cleanly.",
		Parameters:  projection.ThreadParameters(),
		Annotations: mcp.BoundedLocalAnnotations(),
	}
}

func ProposalKnowledgeRead(name string) bool {
	switch name {
	case "project_memory_read", ArtifactList, ArtifactRead:
		return true
	}
	return false
}

func ProposalTools(knowledge bool) []mcp.ToolDef {
	properties := projection.ThreadAssignmentProperties()
	properties["prompt"] = map[string]any{"type": "string", "description": "The complete user-visible assignment for the suggested thread"}
	properties["use_worktree"] = map[string]any{"type": "boolean", "description": "Whether the assignment will need an isolated writable Git worktree after confirmation"}
	tools := threadTools(mcp.ToolDef{
		Name:        ProposalTool,
		Label:       "Suggest a project thread",
		Description: "Suggest one concrete task for the user to review. This does not start a thread or change any file. Use thread_id only for a compatible existing child.",
		Annotations: mcp.ReadOnlyAnnotations(),
	}, properties)
	if !knowledge {
		delete(properties, "thread_id")
		return slices.DeleteFunc(tools, func(tool mcp.ToolDef) bool { return tool.Name != ProposalTool })
	}
	for _, definition := range KnowledgeTools() {
		if ProposalKnowledgeRead(definition.Name) {
			tools = append(tools, definition)
		}
	}
	return tools
}

func SecurityTools() []mcp.ToolDef {
	return []mcp.ToolDef{
		{
			Name:        "project_pty_list",
			Label:       "List Sandboxed Project PTYs",
			Description: "List active sandboxed PTY sessions scoped to this project. Host shell terminals are never exposed.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
			Annotations: mcp.ReadOnlyAnnotations(),
		},
		{
			Name:        "project_pty_write_stdin",
			Label:       "Write Stdin to Sandboxed PTY",
			Description: "Write input bytes into a project-scoped sandboxed PTY session after passing policy checks and interactive critical approval.",
			Parameters:  projection.PTYInputParameters(),
		},
		{
			Name:        "tool_relay_request_grant",
			Label:       "Request Ephemeral ToolRelay Grant",
			Description: "Issue a short-lived ToolRelay grant for an upstream HTTPS target so solird injects the referenced secret server-side without exposing raw credentials to the agent.",
			Parameters:  projection.RelayGrantParameters(),
		},
	}
}

func KnowledgeTools() []mcp.ToolDef {
	return []mcp.ToolDef{
		{
			Name:        "project_memory_read",
			Label:       "Read Project Memory",
			Description: "Read the shared MEMORY.md notes persisted for this project.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
			Annotations: mcp.ReadOnlyAnnotations(),
		},
		{
			Name:        "project_memory_write",
			Label:       "Write Project Memory",
			Description: "Update the shared MEMORY.md for this project. Defaults to mode=\"append\" with automatic attribution.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"content"},
				"properties": map[string]any{
					"content": map[string]any{"type": "string", "description": "Note content to append or write"},
					"mode":    map[string]any{"type": "string", "enum": []string{"append", "replace"}, "description": "append (default) or replace"},
				},
			},
			Annotations: mcp.BoundedLocalAnnotations(),
		},
		{
			Name:        ArtifactList,
			Label:       "List Project Files",
			Description: "List thread artifacts, or read-only project inputs when scope is inputs.",
			Parameters:  artifactQuery(false),
			Annotations: mcp.ReadOnlyAnnotations(),
		},
		{
			Name:        ArtifactRead,
			Label:       "Read Project File",
			Description: "Read a thread artifact or a versioned read-only project input.",
			Parameters:  artifactQuery(true),
			Annotations: mcp.ReadOnlyAnnotations(),
		},
		{
			Name:        "project_artifact_write",
			Label:       "Write Project Artifact",
			Description: "Deposit a report, spec, HTML preview, CSV, or deliverable file into shared project workspace/artifacts/.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"path", "content"},
				"properties": map[string]any{
					"path":     map[string]any{"type": "string", "description": "Relative filename under artifacts/, e.g. reports/audit.md"},
					"title":    map[string]any{"type": "string", "description": "Human-readable artifact title"},
					"content":  map[string]any{"type": "string", "description": "UTF-8 text or base64 payload"},
					"encoding": map[string]any{"type": "string", "enum": []string{"utf8", "base64"}, "description": "Content encoding (default utf8)"},
				},
			},
			Annotations: mcp.BoundedLocalAnnotations(),
		},
	}
}

func WorkspaceTools() []mcp.ToolDef {
	return []mcp.ToolDef{
		{
			Name:        "solir_list_employees",
			Label:       "List Solir Employees",
			Description: "List all configured Solir digital employees (agent profiles) with their roles, default CLI tools, system prompts, and completed task counts.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
			Annotations: mcp.ReadOnlyAnnotations(),
		},
		{
			Name:        "solir_create_employee",
			Label:       "Create or Update Solir Employee",
			Description: "Create a new Solir digital employee (agent profile) or update an existing one when id is provided. Immediately persists and syncs to the Employees UI.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"name"},
				"properties": map[string]any{
					"id":              map[string]any{"type": "string", "description": "Optional existing profile ID to update"},
					"name":            map[string]any{"type": "string", "description": "Display name for the employee"},
					"role":            map[string]any{"type": "string", "description": "Short role specialty label"},
					"description":     map[string]any{"type": "string", "description": "Concise summary of responsibilities"},
					"default_tool_id": map[string]any{"type": "string", "description": "Default CLI engine id (claude, codex, gemini, agy, qwen, grok, dsh, opencode, pi, auto)"},
					"system_prompt":   map[string]any{"type": "string", "description": "Behavioral instructions injected when chatting with this employee"},
				},
			},
			Annotations: mcp.BoundedLocalAnnotations(),
		},
		{
			Name:        "solir_delete_employee",
			Label:       "Delete Solir Employee",
			Description: "Delete an existing Solir digital employee by profile_id.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"profile_id"},
				"properties": map[string]any{
					"profile_id": map[string]any{"type": "string", "description": "Target employee profile ID"},
				},
			},
		},
		{
			Name:        "solir_list_automations",
			Label:       "List Solir Automations",
			Description: "List all configured Solir automations and available non-archived projects so you can pick an accurate project_id.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
			Annotations: mcp.ReadOnlyAnnotations(),
		},
		{
			Name:        "solir_create_automation",
			Label:       "Create or Update Solir Automation",
			Description: "Create a new Solir automation trigger or update an existing one when id is provided. Immediately persists and syncs to the Automation UI.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"name", "prompt"},
				"properties": map[string]any{
					"id":         map[string]any{"type": "string", "description": "Optional existing automation ID to update"},
					"name":       map[string]any{"type": "string", "description": "Short descriptive automation name"},
					"prompt":     map[string]any{"type": "string", "description": "Task prompt executed when the automation runs"},
					"project_id": map[string]any{"type": "string", "description": "Optional target project ID (defaults to current project when in a project chat; empty for workspace scope)"},
					"tool_id":    map[string]any{"type": "string", "description": "CLI engine id (claude, codex, gemini, agy, qwen, grok, dsh, opencode, pi, auto)"},
					"schedule":   map[string]any{"type": "string", "description": "Trigger cadence such as manual, @hourly, @daily, @weekly, or a cron expression"},
					"enabled":    map[string]any{"type": "boolean", "description": "Whether the automation is enabled (default true)"},
				},
			},
			Annotations: mcp.BoundedLocalAnnotations(),
		},
		{
			Name:        "solir_run_automation",
			Label:       "Run Solir Automation",
			Description: "Trigger an existing Solir automation immediately in a new sandboxed session.",
			Parameters: map[string]any{
				"type":     "object",
				"required": []string{"automation_id"},
				"properties": map[string]any{
					"automation_id": map[string]any{"type": "string", "description": "Target automation ID"},
				},
			},
			Annotations: mcp.BoundedLocalAnnotations(),
		},
	}
}

func IsWorkspaceTool(name string) bool {
	switch name {
	case "solir_list_employees",
		"solir_create_employee",
		"solir_delete_employee",
		"solir_list_automations",
		"solir_create_automation",
		"solir_run_automation":
		return true
	default:
		return false
	}
}
