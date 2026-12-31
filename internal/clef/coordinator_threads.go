package clef

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/clef/projection"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func (g *Gateway) coordListThreads(ctx context.Context, project, parent string) (mcp.ToolResult, error) {
	var threads []*clefpb.SessionThread
	for _, child := range g.coordinatorThreads(project, parent) {
		threads = append(threads, g.buildSessionThreadSummary(ctx, child))
	}
	return jsonCoordinatorResult(projection.ThreadViews(threads, g.scrubber.ScrubString))
}

func (g *Gateway) parseThreadTarget(projectID, parent string, rawInput json.RawMessage) (*clefpb.Session, error) {
	var in struct {
		ThreadID string `json:"thread_id"`
	}
	if err := json.Unmarshal(rawInput, &in); err != nil {
		return nil, err
	}
	sess, err := g.requireProjectThread(projectID, in.ThreadID)
	if err != nil {
		return nil, err
	}
	if parent != "" && !g.visibleCoordinatorChild(sess, parent) {
		return nil, errors.New("thread unavailable to this coordinator")
	}
	return sess, nil
}

func (g *Gateway) coordInspectThread(ctx context.Context, projectID, parent string, rawInput json.RawMessage) (mcp.ToolResult, error) {
	sess, err := g.parseThreadTarget(projectID, parent, rawInput)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	var diffSummary string
	var diffFiles []projects.DiffFile
	if wt := strings.TrimSpace(sess.GetWorktreePath()); wt != "" {
		diffSummary, diffFiles = projects.CollectWorktreeDiff(ctx, wt, sess.GetBaseCommit())
	}
	scrub := g.scrubber.ScrubString
	for i, file := range diffFiles {
		diffFiles[i].Path = scrub(file.Path)
		diffFiles[i].Patch = scrub(file.Patch)
	}
	return jsonCoordinatorResult(map[string]any{
		"thread_id":     sess.GetId(),
		"title":         scrub(sess.GetTitle()),
		"cli":           scrub(sess.GetToolId()),
		"model":         scrub(sess.GetModel()),
		"effort":        scrub(sess.GetEffort()),
		"branch":        scrub(sess.GetBranch()),
		"worktree_path": scrub(sess.GetWorktreePath()),
		"worktree_mode": sess.GetWorktreeMode(),
		"status":        g.sessionStatus(sess.GetId()),
		"diff_summary":  scrub(diffSummary),
		"diff_files":    diffFiles,
		"output_tail":   scrub(g.inspectedOutput(sess)),
	})
}

func (g *Gateway) inspectedOutput(sess *clefpb.Session) string {
	if output := g.lastSessionOutput(sess.Id); output != "" || g.cfg.Sessions == nil {
		return output
	}
	history := g.cfg.Sessions.History(sess.Id)
	output := orchestration.LatestAssistantOutput(history, sess.ToolId, envelopeToStreamBlock)
	return truncateOutputTail(output, maxCoordinatorOutputTail)
}

func (g *Gateway) coordStopThread(projectID, parent string, rawInput json.RawMessage) (mcp.ToolResult, error) {
	sess, err := g.parseThreadTarget(projectID, parent, rawInput)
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
