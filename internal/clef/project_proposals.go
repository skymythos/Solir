package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/mcp"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	proposeMode               = "propose"
	startThreadsMode          = "start_threads"
	dispatchThreadTool        = "project_dispatch_thread"
	proposalTool              = "project_propose_thread"
	proposalStatus            = "proposed"
	maxThreadProposals        = 4
	maxThreadStarts           = 2
	maxProposalTitleBytes     = 512
	maxProposalPromptBytes    = 16384
	maxProposalNoteBytes      = 4096
	maxProposalSelectionBytes = 256
)

const projectProposalPrompt = "You are the user's read-only project conversation. Answer questions directly, including questions while other threads work. Inspect the existing threads only when helpful. For work that needs a separate thread, call the solir-coordinator MCP project_propose_thread tool once per independent assignment, at most four. Prefer extending an appropriate idle child via thread_id. Use the user's language, a short title and a self-contained assignment that preserves their constraints. Use use_worktree=true only for edits or file-mutating tests, based on Git HEAD without uncommitted edits. The user can review and start suggestions separately. Do not execute tasks, edit files, run commands, use built-in subagents, announce that work started, invent links, or poll. Mention only suggestions the tool accepted."

type coordinatorRequestKey struct{}
type projectActionKey struct{}

func (g *Gateway) proposing(sid string) bool {
	mode, _ := g.turnModes.Load(sid)
	return mode == proposeMode
}

func projectAction(in *clefpb.SendPromptRequest) bool {
	return in.GetWorkspaceMode() == proposeMode || in.GetWorkspaceMode() == startThreadsMode || len(in.GetThreadStarts()) > 0
}

func explicitProjectAction(ctx context.Context, in *clefpb.SendPromptRequest) bool {
	return !projectAction(in) || ctx.Value(projectActionKey{}) == in
}

func (g *Gateway) localProjectThread(sess *clefpb.Session) bool {
	return sess != nil && !sess.Archived && localReviewEnv(sess.ExecutionEnv) && sess.SshHostId == "" && g.localThread(sess)
}

func (g *Gateway) localCoordinator(sess *clefpb.Session) bool {
	return g.orch != nil && g.cfg.Sessions != nil && g.localProjectThread(sess) && !sess.GetSideChat() && g.isProjectMainChatSession(sess)
}

func (g *Gateway) projectActionContext(ctx context.Context, conn *peerConn, req *clefpb.SendPromptRequest, startKey string) (context.Context, error) {
	if !projectAction(req) {
		return ctx, nil
	}
	if err := ctx.Err(); err != nil {
		return ctx, err
	}
	if err := g.validateProjectAction(conn, req, startKey); err != nil {
		return ctx, err
	}
	return context.WithValue(ctx, projectActionKey{}, req), nil
}

func (g *Gateway) validateProjectAction(conn *peerConn, req *clefpb.SendPromptRequest, startKey string) error {
	if err := requireLocalIPCPeer(conn, "project suggestions require local submission"); err != nil {
		return err
	}
	if !g.localCoordinator(g.sessionSnapshot(req.SessionId)) {
		return errors.New("project suggestions require a local project coordinator")
	}
	if req.WorkspaceMode == proposeMode && len(req.ThreadStarts) == 0 {
		return nil
	}
	return g.validateThreadStarts(req, startKey)
}

func (g *Gateway) validateThreadStarts(req *clefpb.SendPromptRequest, key string) error {
	if req.WorkspaceMode != startThreadsMode || strings.TrimSpace(key) == "" || len(req.ThreadStarts) == 0 || len(req.ThreadStarts) > maxThreadStarts {
		return errors.New("start one or two suggestions with a request key")
	}
	if req.HandoffConfirmed || req.AgentProfileId != nil || len(req.Attachments)+len(req.MountedSkills)+len(req.MountedMcps) > 0 {
		return errors.New("thread starts accept only reviewed assignments and notes")
	}
	return g.validateThreadSelections(req.ThreadStarts)
}

func (g *Gateway) validateThreadSelections(selections []*clefpb.ThreadStart) error {
	seen := make(map[string]bool)
	for _, start := range selections {
		id := start.GetProposalId()
		if !isSingleSafeSegment(id) || seen[id] {
			return errors.New("missing or duplicate suggestion")
		}
		if len(start.GetNote()) > maxProposalNoteBytes || !g.validRuntimeOptions(start.GetModel(), start.GetEffort()) {
			return errors.New("invalid thread options")
		}
		seen[id] = true
	}
	return nil
}

func validSelection(value string) bool {
	return len(value) <= maxProposalSelectionBytes && !strings.ContainsAny(value, "\x00\n\r\t ") && !strings.HasPrefix(value, "-")
}

func (g *Gateway) visibleProposalChild(child *clefpb.Session, parent string) bool {
	if !g.localProjectThread(child) || child.ParentSessionId != parent || child.SideChat || parent == "" || child.Id == parent {
		return false
	}
	switch child.WorktreeMode {
	case "worktree":
		return hasReviewBaseline(child) && g.validateWorkspaceLocation(child) == nil
	case "direct", "":
		return child.WorktreePath == "" && child.BaselineRevision == ""
	default:
		return false
	}
}

func (g *Gateway) validateProposalChild(child *clefpb.Session, parent string, p parsedDispatchThread) error {
	if !g.visibleProposalChild(child, parent) || (p.cli != "" && p.cli != child.ToolId) {
		return errors.New("suggestion requires a compatible local child of this coordinator")
	}
	if child.PendingApproval || g.threadBusy(child.Id) {
		return errors.New("finish the current thread action first")
	}
	return g.validateProposalWorkspace(child, p.useWorktreeRequested)
}

func (g *Gateway) validateProposalWorkspace(child *clefpb.Session, write bool) error {
	if write && child.WorktreeMode != "worktree" {
		return errors.New("approved edit requires an isolated worktree")
	}
	if !write && child.WorktreeMode == "worktree" {
		_, review, err := g.currentReview(g.baseCtx, child.ProjectId, child.Id)
		if err != nil || len(review.Status.Files) > 0 || review.Status.HeadSHA != child.BaseCommit {
			return errors.New("start a new read-only thread to exclude existing changes")
		}
	}
	return nil
}

func (g *Gateway) proposedTarget(project, parent string, p parsedDispatchThread) (*clefpb.Session, error) {
	if p.threadID == "" {
		if p.useWorktreeRequested && !g.projectSnapshot(project).GetIsGitRepo() {
			return nil, errors.New("editing requires a Git worktree")
		}
		return nil, nil
	}
	if !g.proposalKnowledgeEnabled(parent) {
		return nil, errors.New("start a new thread after a reviewed handoff")
	}
	child, err := g.requireProjectThread(project, p.threadID)
	if err != nil {
		return nil, err
	}
	if err := g.validateProposalChild(child, parent, p); err != nil {
		return nil, err
	}
	if err := g.validateReuseThreadEligibility(parent, child, p); err != nil {
		return nil, err
	}
	return child, nil
}

func (g *Gateway) proposalOptions(project, parent string, p parsedDispatchThread) (string, string, string, error) {
	child, err := g.proposedTarget(project, parent, p)
	if err != nil {
		return "", "", "", err
	}
	if child != nil {
		return g.resolveContinueThreadTarget(child, project, parent, p)
	}
	cli, model, effort, _, err := g.resolveDispatchTarget(project, parent, p)
	return cli, model, effort, err
}

func (g *Gateway) coordProposeThread(ctx context.Context, project, sid string, raw json.RawMessage) (mcp.ToolResult, error) {
	run := g.dispatchRun(sid)
	if run == "" || !g.proposing(sid) || ctx.Value(coordinatorRequestKey{}) != run {
		return mcp.ToolResult{}, errors.New("inactive project suggestion")
	}
	parent, err := g.activeSession(sid)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	if parent.ProjectId != project || !g.localProjectThread(parent) || !g.isProjectMainChatSession(parent) {
		return mcp.ToolResult{}, errors.New("only the local coordinator can suggest work")
	}
	act, err := g.prepareSuggestion(parent, run, raw)
	if err != nil {
		return mcp.ToolResult{}, err
	}
	if err := g.saveThreadProposal(ctx, act); err != nil {
		return mcp.ToolResult{}, err
	}
	return jsonCoordinatorResult(map[string]any{"proposal_id": act.Id, "status": proposalStatus, "title": act.Role})
}

func (g *Gateway) prepareSuggestion(parent *clefpb.Session, run string, raw json.RawMessage) (*clefpb.SubagentActivity, error) {
	p, err := parseDispatchThreadInput(raw)
	if err != nil {
		return nil, err
	}
	if p.wait || p.waveID != "" || p.wakePolicy != "" || len(p.title) > maxProposalTitleBytes || len(p.prompt) > maxProposalPromptBytes {
		return nil, errors.New("invalid suggestion parameters")
	}
	cli, model, effort, err := g.proposalOptions(parent.ProjectId, parent.Id, p)
	if err != nil {
		return nil, err
	}
	if cli == "" || !g.validRuntimeOptions(cli, model, effort) {
		return nil, errors.New("invalid suggested runtime")
	}
	return &clefpb.SubagentActivity{
		Id: g.orch.nextID("proposal"), ParentSessionId: parent.Id,
		Role: g.scrubber.ScrubString(p.title), Prompt: g.scrubber.ScrubString(p.prompt),
		ToolId: cli, Model: model, Status: clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING,
		Proposal: &clefpb.ThreadProposal{RequestRunId: run, Effort: effort, UseWorktree: p.useWorktreeRequested, TargetSessionId: p.threadID, Epoch: parent.Epoch},
	}, nil
}

func (g *Gateway) validRuntimeOptions(values ...string) bool {
	for _, value := range values {
		if !validSelection(value) || g.scrubber.ScrubString(value) != value {
			return false
		}
	}
	return true
}

func (g *Gateway) saveThreadProposal(ctx context.Context, act *clefpb.SubagentActivity) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	g.runStateMu.RLock()
	active := g.sessionActivity[act.ParentSessionId]
	if active.runID != act.Proposal.RequestRunId || active.status != sessionlog.RunRunning || !g.proposing(act.ParentSessionId) {
		g.runStateMu.RUnlock()
		return errors.New("suggestion turn changed")
	}
	saved, err := g.orch.addProposal(act)
	g.runStateMu.RUnlock()
	if err != nil {
		return err
	}
	if err := g.writePersistedState(); err != nil {
		g.orch.removeProposal(act.Id)
		return fmt.Errorf("save suggestion: %w", err)
	}
	g.publishSuggestion(saved)
	return nil
}

func (g *Gateway) publishSuggestion(act *clefpb.SubagentActivity) {
	if current := g.orch.proposal(act.Id); current != nil {
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_ORCHESTRATION, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SUBAGENT_UPDATED, current.ParentSessionId, current)
	}
}

func (g *Gateway) linkStartedThread(item *clefpb.SubagentActivity, childID, childRunID string) {
	if item == nil {
		return
	}
	if result := g.orch.finishProposal(item.Id, item.RunId, childID, childRunID, nil); result != nil {
		g.savePersistedState()
		g.publishSuggestion(result)
	}
}

func markProposalResult(act *clefpb.SubagentActivity, childID, childRunID string, err error) {
	act.Proposal.ChildRunId = childRunID
	act.ChildSessionId = childID
	act.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	act.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_COMPLETED
	if err != nil {
		act.Status = clefpb.SubagentStatus_SUBAGENT_STATUS_FAILED
		act.Summary = err.Error()
	}
}
