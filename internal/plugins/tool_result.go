package plugins

import (
	"encoding/json"

	"github.com/SkyMythos-ai/skybot/internal/mcp"
)

func JSONToolResult(v any) (mcp.ToolResult, error) {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return mcp.ToolResult{}, err
	}
	return mcp.TextToolResult(string(b), nil), nil
}
