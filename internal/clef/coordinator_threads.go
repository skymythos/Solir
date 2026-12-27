package clef

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) coordListThreads(ctx context.Context, projectID string) (mcp.ToolResult, error) {
	threads := g.collectSessionThreads(ctx, projectID)
	type threadView struct {
		ID           string `json:"id"`
		Title        string `json:"title"`
		CLI          string `json:"cli"`
		Model        string `json:"model,omitempty"`
		Effort       string `json:"effort,omitempty"`
		Branch       string `json:"branch"`
		WorktreePath string `json:"worktree_path"`
		WorktreeMode string `json:"worktree_mode"`
		Status       string `json:"status"`
		DiffSummary  string `json:"diff_summary"`
		DiffFiles    int32  `json:"diff_file_count"`
		Added        int32  `json:"added"`
		Deleted      int32  `json:"deleted"`
	}
	views := make([]threadView, 0, len(threads))
	for _, th := range threads {
		views = append(views, threadView{
			ID: th.GetId(), Title: th.GetTitle(), CLI: th.GetCli(), Model: th.GetModel(), Effort: th.GetEffort(), Branch: th.GetBranch(),
			WorktreePath: th.GetWorktreePath(), WorktreeMode: th.GetWorktreeMode(), Status: th.GetStatus(),
			DiffSummary: th.GetDiffSummary(), DiffFiles: th.GetDiffFileCount(), Added: th.GetAdded(), Deleted: th.GetDeleted(),
		})
	}
	return jsonCoordinatorResult(views)
}

func (g *Gateway) parseThreadTarget(projectID string, rawInput json.RawMessage) (*clefpb.Session, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return nil, err
	}
	return g.requireProjectThread(projectID, in.ThreadID)
}

func (g *Gateway) coordInspectThread(ctx context.Context, projectID string, rawInput json.RawMessage) (mcp.ToolResult, error) {
	sess, err := g.parseThreadTarget(projectID, rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	var diffSummary string
	var diffFiles []projects.DiffFile
	if wt := strings.TrimSpace(sess.GetWorktreePath()); wt != "" {
		diffSummary, diffFiles = projects.CollectWorktreeDiff(ctx, wt, sess.GetBaseCommit())
	}
	return jsonCoordinatorResult(map[string]any{
		"thread_id":     sess.GetId(),
		"title":         sess.GetTitle(),
		"cli":           sess.GetToolId(),
		"model":         sess.GetModel(),
		"effort":        sess.GetEffort(),
		"branch":        sess.GetBranch(),
		"worktree_path": sess.GetWorktreePath(),
		"worktree_mode": sess.GetWorktreeMode(),
		"status":        g.sessionStatus(sess.GetId()),
		"diff_summary":  diffSummary,
		"diff_files":    diffFiles,
		"output_tail":   g.lastSessionOutput(sess.GetId()),
	})
}

func (g *Gateway) coordStopThread(projectID string, rawInput json.RawMessage) (mcp.ToolResult, error) {
	sess, err := g.parseThreadTarget(projectID, rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	if g.cfg.Loop != nil {
		g.cfg.Loop.StopSession(sess.GetId())
	}
	g.setSessionRunStatus(sess.GetId(), "stopped")
	if parentID := strings.TrimSpace(sess.GetParentSessionId()); parentID != "" {
		g.upsertAndPublishSubagent(&clefpb.SubagentActivity{
			Id:              sess.GetId(),
			ParentSessionId: parentID,
			ChildSessionId:  sess.GetId(),
			Role:            fallbackStr(sess.GetTitle(), "thread"),
			ToolId:          sess.GetToolId(),
			Model:           sess.GetModel(),
			Status:          clefpb.SubagentStatus_SUBAGENT_STATUS_INTERRUPTED,
			Summary:         "Stopped by coordinator",
			Output:          g.scrubber.ScrubString(g.lastSessionOutput(sess.GetId())),
			UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
		})
	}
	return jsonCoordinatorResult(map[string]any{
		"thread_id": sess.GetId(), "status": sessionlog.RunStopped,
	})
}
