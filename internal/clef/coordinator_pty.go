package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
)

func (g *Gateway) executeProjectPTYCoordinatorTool(
	ctx context.Context,
	projectID, name string,
	rawInput json.RawMessage,
) (mcp.ToolResult, bool, error) {
	switch name {
	case "project_pty_list":
		res, err := g.coordProjectPTYList(projectID)
		return res, true, err
	case "project_pty_write_stdin":
		res, err := g.coordProjectPTYWriteStdin(ctx, projectID, rawInput)
		return res, true, err
	default:
		return mcp.ToolResult{}, false, nil
	}
}

func (g *Gateway) coordProjectPTYList(projectID string) (mcp.ToolResult, error) {
	type ptyView struct {
		SessionID   string `json:"session_id"`
		ProjectID   string `json:"project_id"`
		Cwd         string `json:"cwd"`
		Profile     string `json:"profile"`
		Cols        uint16 `json:"cols"`
		Rows        uint16 `json:"rows"`
		Running     bool   `json:"running"`
		CreatedAtMs int64  `json:"created_at_ms"`
	}
	view := g.PTYAgentView()
	if view == nil {
		return jsonCoordinatorResult(map[string]any{"sessions": []ptyView{}})
	}
	infos := view.List(projectID)
	out := make([]ptyView, 0, len(infos))
	for _, info := range infos {
		out = append(out, ptyView{
			SessionID:   info.SessionID,
			ProjectID:   info.ProjectID,
			Cwd:         info.Cwd,
			Profile:     string(info.Profile),
			Cols:        info.Cols,
			Rows:        info.Rows,
			Running:     info.Running,
			CreatedAtMs: info.CreatedAtMs,
		})
	}
	return jsonCoordinatorResult(map[string]any{"sessions": out})
}

func (g *Gateway) coordProjectPTYWriteStdin(
	ctx context.Context,
	projectID string,
	rawInput json.RawMessage,
) (mcp.ToolResult, error) {
	var in struct {
		PTYSessionID string `json:"pty_session_id"`
		Input        string `json:"input"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return mcp.ToolResult{}, fmt.Errorf("invalid pty write input: %w", err)
	}
	ptyID := strings.TrimSpace(in.PTYSessionID)
	if ptyID == "" {
		return mcp.ToolResult{}, errors.New("pty_session_id is required")
	}
	view := g.PTYAgentView()
	if view == nil {
		return mcp.ToolResult{}, errors.New("pty agent view unavailable")
	}
	if !hasProjectSandboxedPTY(view, projectID, ptyID) {
		return mcp.ToolResult{}, fmt.Errorf("sandboxed pty %q not found in project %q", ptyID, projectID)
	}
	if err := view.Write(ctx, ptyID, []byte(in.Input)); err != nil {
		return mcp.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{
		"ok":             true,
		"pty_session_id": ptyID,
		"bytes_written":  len(in.Input),
	})
}

func hasProjectSandboxedPTY(view *sandbox.AgentPTYView, projectID, ptySessionID string) bool {
	for _, info := range view.List(projectID) {
		if info.SessionID == ptySessionID && info.ProjectID == projectID {
			return true
		}
	}
	return false
}
