package orchestration

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
)

type EmployeeView struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Role           string `json:"role"`
	Description    string `json:"description"`
	DefaultToolID  string `json:"default_tool_id"`
	SystemPrompt   string `json:"system_prompt,omitempty"`
	CompletedCount int32  `json:"completed_count"`
}

type AutomationView struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ProjectID string `json:"project_id,omitempty"`
	ToolID    string `json:"tool_id"`
	Prompt    string `json:"prompt"`
	Schedule  string `json:"schedule"`
	Enabled   bool   `json:"enabled"`
	LastRunAt string `json:"last_run_at,omitempty"`
}

type ProjectRefView struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Dir  string `json:"dir"`
}

func BuildEmployeesPayload(profiles []*clefpb.AgentProfile) map[string]any {
	views := make([]EmployeeView, 0, len(profiles))
	for _, p := range profiles {
		views = append(views, EmployeeView{
			ID:             p.GetId(),
			Name:           p.GetName(),
			Role:           p.GetRole(),
			Description:    p.GetDescription(),
			DefaultToolID:  p.GetDefaultToolId(),
			SystemPrompt:   p.GetSystemPrompt(),
			CompletedCount: p.GetCompletedCount(),
		})
	}
	return map[string]any{"employees": views}
}

func ParseEmployeeInput(rawInput json.RawMessage) (*clefpb.AgentProfile, error) {
	var in struct {
		ID            string `json:"id"`
		Name          string `json:"name"`
		Role          string `json:"role"`
		Description   string `json:"description"`
		DefaultToolID string `json:"default_tool_id"`
		SystemPrompt  string `json:"system_prompt"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return nil, fmt.Errorf("invalid employee input: %w", err)
	}
	return &clefpb.AgentProfile{
		Id:            in.ID,
		Name:          in.Name,
		Role:          in.Role,
		Description:   in.Description,
		DefaultToolId: in.DefaultToolID,
		SystemPrompt:  in.SystemPrompt,
	}, nil
}

func BuildCreatedEmployeePayload(created *clefpb.AgentProfile) map[string]any {
	return map[string]any{
		"ok": true,
		"employee": EmployeeView{
			ID:             created.GetId(),
			Name:           created.GetName(),
			Role:           created.GetRole(),
			Description:    created.GetDescription(),
			DefaultToolID:  created.GetDefaultToolId(),
			SystemPrompt:   created.GetSystemPrompt(),
			CompletedCount: created.GetCompletedCount(),
		},
	}
}

func ParseDeleteEmployeeID(rawInput json.RawMessage) (string, error) {
	var in struct {
		ProfileID string `json:"profile_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return "", fmt.Errorf("invalid delete employee input: %w", err)
	}
	return in.ProfileID, nil
}

func BuildAutomationsPayload(autos []*clefpb.Automation, projs []*clefpb.Project) map[string]any {
	autoViews := make([]AutomationView, 0, len(autos))
	for _, a := range autos {
		autoViews = append(autoViews, AutomationView{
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
	projViews := make([]ProjectRefView, 0, len(projs))
	for _, p := range projs {
		if p == nil || p.GetArchived() {
			continue
		}
		projViews = append(projViews, ProjectRefView{ID: p.GetId(), Name: p.GetName(), Dir: p.GetDir()})
	}
	sort.Slice(projViews, func(i, j int) bool { return projViews[i].Name < projViews[j].Name })
	return map[string]any{"automations": autoViews, "projects": projViews}
}

func ParseAutomationInput(scopeProjectID, workspaceSentinel string, rawInput json.RawMessage) (*clefpb.Automation, error) {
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
		return nil, fmt.Errorf("invalid automation input: %w", err)
	}
	projectID := strings.TrimSpace(in.ProjectID)
	if projectID == "" && scopeProjectID != "" && scopeProjectID != workspaceSentinel {
		projectID = scopeProjectID
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	return &clefpb.Automation{
		Id: in.ID, Name: in.Name, ProjectId: projectID, ToolId: in.ToolID,
		Prompt: in.Prompt, Schedule: in.Schedule, Enabled: enabled,
	}, nil
}

func BuildCreatedAutomationPayload(created *clefpb.Automation) map[string]any {
	return map[string]any{
		"ok": true,
		"automation": AutomationView{
			ID:        created.GetId(),
			Name:      created.GetName(),
			ProjectID: created.GetProjectId(),
			ToolID:    created.GetToolId(),
			Prompt:    created.GetPrompt(),
			Schedule:  created.GetSchedule(),
			Enabled:   created.GetEnabled(),
			LastRunAt: created.GetLastRunAt(),
		},
	}
}

func ParseRunAutomationID(rawInput json.RawMessage) (string, error) {
	var in struct {
		AutomationID string `json:"automation_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return "", fmt.Errorf("invalid run automation input: %w", err)
	}
	return in.AutomationID, nil
}
