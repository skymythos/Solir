package clef

import (
	"context"
	"encoding/json"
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
	return jsonCoordinatorResult(orchestration.BuildEmployeesPayload(g.listProfilesSortedPB()))
}

func (g *Gateway) coordCreateEmployee(rawInput json.RawMessage) (mcp.ToolResult, error) {
	input, err := orchestration.ParseEmployeeInput(rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	created, err := g.upsertAgentProfileInternal(input)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return jsonCoordinatorResult(orchestration.BuildCreatedEmployeePayload(created))
}

func (g *Gateway) coordDeleteEmployee(rawInput json.RawMessage) (mcp.ToolResult, error) {
	profileID, err := orchestration.ParseDeleteEmployeeID(rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	deleted, err := g.deleteAgentProfileInternal(profileID)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{"profile_id": strings.TrimSpace(profileID), "deleted": deleted})
}

func (g *Gateway) coordListAutomations() (mcp.ToolResult, error) {
	return jsonCoordinatorResult(orchestration.BuildAutomationsPayload(g.listAutomationsSortedPB(), g.listProjectsPB()))
}

func (g *Gateway) coordCreateAutomation(scopeProjectID string, rawInput json.RawMessage) (mcp.ToolResult, error) {
	input, err := orchestration.ParseAutomationInput(scopeProjectID, workspaceScopeProjectID, rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	created, err := g.upsertAutomationInternal(input)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return jsonCoordinatorResult(orchestration.BuildCreatedAutomationPayload(created))
}

func (g *Gateway) coordRunAutomation(ctx context.Context, rawInput json.RawMessage) (mcp.ToolResult, error) {
	automationID, err := orchestration.ParseRunAutomationID(rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	ev, err := g.runAutomationInternal(ctx, automationID)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"ok":            true,
		"automation_id": strings.TrimSpace(automationID),
		"session_id":    ev.GetSessionId(),
		"run_id":        ev.GetRunId(),
		"status":        sessionlog.RunRunning,
	})
}
