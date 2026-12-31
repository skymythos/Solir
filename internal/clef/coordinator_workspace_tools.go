package clef

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const workspaceScopeProjectID = "__workspace__"

func isGeneralChatSession(sess *clefpb.Session) bool {
	if sess == nil {
		return false
	}
	return strings.TrimSpace(sess.GetProjectId()) == "" &&
		strings.TrimSpace(sess.GetParentSessionId()) == ""
}

func generalChatToolsList() []mcp.ToolDef {
	return append(orchestration.WorkspaceTools(), a2uiCoordinatorToolDef())
}

func (g *Gateway) executeWorkspaceManagementTool(
	ctx context.Context,
	projectID, name string,
	rawInput json.RawMessage,
) (mcp.ToolResult, bool, error) {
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
		return mcp.ToolResult{}, false, nil
	}
}

func (g *Gateway) coordListEmployees() (mcp.ToolResult, error) {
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

func (g *Gateway) coordCreateEmployee(rawInput json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		ID            string `json:"id"`
		Name          string `json:"name"`
		Role          string `json:"role"`
		Description   string `json:"description"`
		DefaultToolID string `json:"default_tool_id"`
		SystemPrompt  string `json:"system_prompt"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return mcp.ToolResult{}, fmt.Errorf("invalid employee input: %w", err)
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
		return mcp.ToolResult{}, err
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

func (g *Gateway) coordDeleteEmployee(rawInput json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		ProfileID string `json:"profile_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return mcp.ToolResult{}, fmt.Errorf("invalid delete employee input: %w", err)
	}
	deleted, err := g.deleteAgentProfileInternal(in.ProfileID)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"profile_id": strings.TrimSpace(in.ProfileID),
		"deleted":    deleted,
	})
}

func (g *Gateway) coordListAutomations() (mcp.ToolResult, error) {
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

func (g *Gateway) coordCreateAutomation(scopeProjectID string, rawInput json.RawMessage) (mcp.ToolResult, error) {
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
		return mcp.ToolResult{}, fmt.Errorf("invalid automation input: %w", err)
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
		return mcp.ToolResult{}, err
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

func (g *Gateway) coordRunAutomation(ctx context.Context, rawInput json.RawMessage) (mcp.ToolResult, error) {
	var in struct {
		AutomationID string `json:"automation_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return mcp.ToolResult{}, fmt.Errorf("invalid run automation input: %w", err)
	}
	ev, err := g.runAutomationInternal(ctx, in.AutomationID)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"ok":            true,
		"automation_id": strings.TrimSpace(in.AutomationID),
		"session_id":    ev.GetSessionId(),
		"run_id":        ev.GetRunId(),
		"status":        sessionlog.RunRunning,
	})
}
