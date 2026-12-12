package clef

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/piruntime"
)

const workspaceScopeProjectID = "__workspace__"

func isGeneralChatSession(sess *clefpb.Session) bool {
	if sess == nil {
		return false
	}
	return strings.TrimSpace(sess.GetProjectId()) == "" &&
		strings.TrimSpace(sess.GetParentSessionId()) == ""
}

func workspaceManagementToolsList() []piruntime.ToolDef {
	return []piruntime.ToolDef{
		{
			Name:        "solir_list_employees",
			Label:       "List Solir Employees",
			Description: "List all configured Solir digital employees (agent profiles) with their roles, default CLI tools, system prompts, and completed task counts.",
			Parameters:  map[string]any{"type": "object", "properties": map[string]any{}},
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
					"default_tool_id": map[string]any{"type": "string", "description": "Default CLI engine id (claude, codex, gemini, agy, qwen, pi, auto)"},
					"system_prompt":   map[string]any{"type": "string", "description": "Behavioral instructions injected when chatting with this employee"},
				},
			},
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
					"tool_id":    map[string]any{"type": "string", "description": "CLI engine id (claude, codex, gemini, agy, qwen, pi, auto)"},
					"schedule":   map[string]any{"type": "string", "description": "Trigger cadence such as manual, @hourly, @daily, @weekly, or a cron expression"},
					"enabled":    map[string]any{"type": "boolean", "description": "Whether the automation is enabled (default true)"},
				},
			},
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
		},
	}
}

func generalChatToolsList() []piruntime.ToolDef {
	return append(workspaceManagementToolsList(), a2uiCoordinatorToolDef())
}

func isWorkspaceManagementTool(name string) bool {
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

func (g *Gateway) executeWorkspaceManagementTool(
	ctx context.Context,
	projectID, name string,
	rawInput json.RawMessage,
) (piruntime.ToolResult, bool, error) {
	switch name {
	case "solir_list_employees":
		res, err := g.coordListEmployees()
		return res, true, err
	case "solir_create_employee":
		res, err := g.coordCreateEmployee(rawInput)
		return res, true, err
	case "solir_delete_employee":
		res, err := g.coordDeleteEmployee(rawInput)
		return res, true, err
	case "solir_list_automations":
		res, err := g.coordListAutomations()
		return res, true, err
	case "solir_create_automation":
		res, err := g.coordCreateAutomation(projectID, rawInput)
		return res, true, err
	case "solir_run_automation":
		res, err := g.coordRunAutomation(ctx, rawInput)
		return res, true, err
	default:
		return piruntime.ToolResult{}, false, nil
	}
}

func (g *Gateway) coordListEmployees() (piruntime.ToolResult, error) {
	profiles := g.listProfilesSortedPB()
	type employeeView struct {
		ID             string `json:"id"`
		Name           string `json:"name"`
		Role           string `json:"role"`
		Description    string `json:"description"`
		DefaultToolID  string `json:"default_tool_id"`
		SystemPrompt   string `json:"system_prompt,omitempty"`
		CompletedCount int32  `json:"completed_count"`
	}
	views := make([]employeeView, 0, len(profiles))
	for _, p := range profiles {
		views = append(views, employeeView{
			ID:             p.GetId(),
			Name:           p.GetName(),
			Role:           p.GetRole(),
			Description:    p.GetDescription(),
			DefaultToolID:  p.GetDefaultToolId(),
			SystemPrompt:   p.GetSystemPrompt(),
			CompletedCount: p.GetCompletedCount(),
		})
	}
	return jsonCoordinatorResult(map[string]any{"employees": views})
}

func (g *Gateway) coordCreateEmployee(rawInput json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ID            string `json:"id"`
		Name          string `json:"name"`
		Role          string `json:"role"`
		Description   string `json:"description"`
		DefaultToolID string `json:"default_tool_id"`
		SystemPrompt  string `json:"system_prompt"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid employee input: %w", err)
	}
	created, err := g.upsertAgentProfileInternal(&clefpb.AgentProfile{
		Id:            in.ID,
		Name:          in.Name,
		Role:          in.Role,
		Description:   in.Description,
		DefaultToolId: in.DefaultToolID,
		SystemPrompt:  in.SystemPrompt,
	})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"ok": true,
		"employee": map[string]any{
			"id":              created.GetId(),
			"name":            created.GetName(),
			"role":            created.GetRole(),
			"description":     created.GetDescription(),
			"default_tool_id": created.GetDefaultToolId(),
			"system_prompt":   created.GetSystemPrompt(),
			"completed_count": created.GetCompletedCount(),
		},
	})
}

func (g *Gateway) coordDeleteEmployee(rawInput json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ProfileID string `json:"profile_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid delete employee input: %w", err)
	}
	deleted, err := g.deleteAgentProfileInternal(in.ProfileID)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"profile_id": strings.TrimSpace(in.ProfileID),
		"deleted":    deleted,
	})
}

func (g *Gateway) coordListAutomations() (piruntime.ToolResult, error) {
	autos := g.listAutomationsSortedPB()
	type automationView struct {
		ID        string `json:"id"`
		Name      string `json:"name"`
		ProjectID string `json:"project_id,omitempty"`
		ToolID    string `json:"tool_id"`
		Prompt    string `json:"prompt"`
		Schedule  string `json:"schedule"`
		Enabled   bool   `json:"enabled"`
		LastRunAt string `json:"last_run_at,omitempty"`
	}
	autoViews := make([]automationView, 0, len(autos))
	for _, a := range autos {
		autoViews = append(autoViews, automationView{
			ID:        a.GetId(),
			Name:      a.GetName(),
			ProjectID: a.GetProjectId(),
			ToolID:    a.GetToolId(),
			Prompt:    a.GetPrompt(),
			Schedule:  a.GetSchedule(),
			Enabled:   a.GetEnabled(),
			LastRunAt: a.GetLastRunAt(),
		})
	}
	type projectRef struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		Dir  string `json:"dir"`
	}
	projs := g.listProjectsPB()
	projViews := make([]projectRef, 0, len(projs))
	for _, p := range projs {
		if p == nil || p.GetArchived() {
			continue
		}
		projViews = append(projViews, projectRef{
			ID:   p.GetId(),
			Name: p.GetName(),
			Dir:  p.GetDir(),
		})
	}
	sort.Slice(projViews, func(i, j int) bool { return projViews[i].Name < projViews[j].Name })
	return jsonCoordinatorResult(map[string]any{
		"automations": autoViews,
		"projects":    projViews,
	})
}

func (g *Gateway) coordCreateAutomation(scopeProjectID string, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		ID        string `json:"id"`
		Name      string `json:"name"`
		Prompt    string `json:"prompt"`
		ProjectID string `json:"project_id"`
		ToolID    string `json:"tool_id"`
		Schedule  string `json:"schedule"`
		Enabled   *bool  `json:"enabled"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid automation input: %w", err)
	}
	projectID := strings.TrimSpace(in.ProjectID)
	if projectID == "" && scopeProjectID != "" && scopeProjectID != workspaceScopeProjectID {
		projectID = scopeProjectID
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	created, err := g.upsertAutomationInternal(&clefpb.Automation{
		Id:        in.ID,
		Name:      in.Name,
		ProjectId: projectID,
		ToolId:    in.ToolID,
		Prompt:    in.Prompt,
		Schedule:  in.Schedule,
		Enabled:   enabled,
	})
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"ok": true,
		"automation": map[string]any{
			"id":          created.GetId(),
			"name":        created.GetName(),
			"project_id":  created.GetProjectId(),
			"tool_id":     created.GetToolId(),
			"prompt":      created.GetPrompt(),
			"schedule":    created.GetSchedule(),
			"enabled":     created.GetEnabled(),
			"last_run_at": created.GetLastRunAt(),
		},
	})
}

func (g *Gateway) coordRunAutomation(ctx context.Context, rawInput json.RawMessage) (piruntime.ToolResult, error) {
	var in struct {
		AutomationID string `json:"automation_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return piruntime.ToolResult{}, fmt.Errorf("invalid run automation input: %w", err)
	}
	ev, err := g.runAutomationInternal(ctx, in.AutomationID)
	if err != nil {
		return piruntime.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"ok":            true,
		"automation_id": strings.TrimSpace(in.AutomationID),
		"session_id":    ev.GetSessionId(),
		"run_id":        ev.GetRunId(),
		"status":        "running",
	})
}
