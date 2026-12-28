package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

type approvedThreadKey struct{}

func (g *Gateway) proposalForStart(parent *clefpb.Session, start *clefpb.ThreadStart) (*clefpb.SubagentActivity, error) {
	item := g.orch.proposal(start.ProposalId)
	p := item.GetProposal()
	if p == nil || item.ParentSessionId != parent.Id || p.Epoch != parent.Epoch || item.RunId != p.RequestRunId || item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_PENDING {
		return nil, errors.New("suggestion expired or already started")
	}
	target := parsedDispatchThread{threadID: p.TargetSessionId, cli: item.ToolId, useWorktreeRequested: p.UseWorktree}
	if _, err := g.proposedTarget(parent.ProjectId, parent.Id, target); err != nil {
		return nil, err
	}
	if err := g.validateRequestedDispatchCLI(g.runtimeCLIs(), item.ToolId); err != nil {
		return nil, err
	}
	if pinned := magpieModel(item.ToolId); pinned != "" && pinned != fallbackStr(start.Model, item.Model) {
		return nil, errors.New("the configured runtime model changed")
	}
	return item, nil
}

func (g *Gateway) prepareThreadBatch(parent *clefpb.Session, req *clefpb.SendPromptRequest) ([]*clefpb.SubagentActivity, error) {
	g.asyncMu.Lock()
	active := g.countActivePendingThreadsLocked(parent.Id)
	g.asyncMu.Unlock()
	if active+len(req.ThreadStarts) > g.coordWaveThreadLimit() {
		return nil, errors.New("coordination wave concurrency limit reached")
	}
	items := make([]*clefpb.SubagentActivity, 0, len(req.ThreadStarts))
	targets := make(map[string]bool)
	for _, start := range req.ThreadStarts {
		item, err := g.proposalForStart(parent, start)
		if err != nil {
			return nil, err
		}
		if len(items) > 0 && items[0].Proposal.RequestRunId != item.Proposal.RequestRunId {
			return nil, errors.New("choose suggestions from a single request")
		}
		id := item.Proposal.TargetSessionId
		if id != "" && targets[id] {
			return nil, errors.New("start only one assignment per existing thread")
		}
		targets[id] = true
		items = append(items, item)
	}
	return items, nil
}

func assignmentPrompt(item *clefpb.SubagentActivity, start *clefpb.ThreadStart) string {
	if start.Note == "" {
		return item.Prompt
	}
	return item.Prompt + "\n\nUser note for this assignment:\n" + start.Note
}

func reviewedReceiver(history sessionlog.ThreadHistory, event sessionlog.EventEnvelope, receiver string) bool {
	return event.Run != nil && history.First.Seq > 0 && event.Seq >= history.First.Seq && event.Run.Receiver == receiver && history.Latest.Receiver == receiver && !event.Restored
}

func (g *Gateway) reviewedRunEvent(sid, run, mode, tool string) (sessionlog.EventEnvelope, error) {
	if g.cfg.Sessions == nil {
		return sessionlog.EventEnvelope{}, errors.New("missing reviewed history")
	}
	history := g.cfg.Sessions.History(sid)
	since := history.First.Seq
	if history.Latest.ID == run {
		since = history.Latest.AcceptedSeq
	}
	events, err := g.cfg.Sessions.Replay(sid, max(0, since-1))
	if err != nil {
		return sessionlog.EventEnvelope{}, err
	}
	receiver := g.receiver(&clefpb.SendPromptRequest{SessionId: sid, ToolId: tool})
	for _, event := range events {
		if event.Run == nil || event.Run.ID != run || event.Type != sessionlog.EventChatPrompt || event.Run.Mode != mode {
			continue
		}
		if reviewedReceiver(history, event, receiver) {
			return event, nil
		}
		break
	}
	return sessionlog.EventEnvelope{}, errors.New("original suggestion is no longer available for this destination")
}

func (g *Gateway) batchReviewRequest(req *clefpb.SendPromptRequest, items []*clefpb.SubagentActivity) (string, error) {
	event, err := g.reviewedRunEvent(req.SessionId, items[0].Proposal.RequestRunId, proposeMode, req.ToolId)
	if err != nil {
		return "", err
	}
	request := envelopeToStreamBlock(event, req.ToolId).GetContent()
	if request == "" {
		return "", errors.New("original suggestion request is no longer available")
	}
	var review strings.Builder
	fmt.Fprintf(&review, "Original request: %s\n", request)
	for i, item := range items {
		fmt.Fprintf(&review, "Selected assignment: %s\n", assignmentPrompt(item, req.ThreadStarts[i]))
	}
	return g.scrubber.ScrubString(review.String()), nil
}

func (g *Gateway) claimThreadBatch(parent *clefpb.Session, req *clefpb.SendPromptRequest, run string) (string, error) {
	items, err := g.prepareThreadBatch(parent, req)
	if err != nil {
		return "", err
	}
	request, err := g.batchReviewRequest(req, items)
	if err != nil {
		return "", err
	}
	if err = g.orch.claimProposals(run, items); err != nil {
		return "", err
	}
	if err = g.writePersistedState(); err != nil {
		g.finishThreadBatch(req, run, err)
		return "", fmt.Errorf("save thread start: %w", err)
	}
	for _, item := range items {
		g.publishSuggestion(item)
	}
	return request, nil
}

func (g *Gateway) finishThreadBatch(req *clefpb.SendPromptRequest, run string, err error) {
	if req.WorkspaceMode == proposeMode {
		confirmed := err == nil && g.cfg.Sessions.History(req.SessionId).Successful.ID == run
		items := g.orch.finishSuggestions(req.SessionId, run, confirmed)
		if len(items) == 0 {
			return
		}
		g.savePersistedState()
		for _, item := range items {
			g.publishSuggestion(item)
		}
		return
	}
	if err == nil || req.WorkspaceMode != startThreadsMode {
		return
	}
	cause := errors.New(g.scrubber.ScrubString(err.Error()))
	for _, start := range req.ThreadStarts {
		if result := g.orch.finishProposal(start.ProposalId, run, "", "", cause); result != nil {
			g.savePersistedState()
			g.publishSuggestion(result)
		}
	}
}

func (g *Gateway) dispatchApprovedThread(ctx context.Context, parent *clefpb.Session, run string, start *clefpb.ThreadStart) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	item := g.orch.proposal(start.ProposalId)
	p := item.GetProposal()
	if p == nil || item.RunId != run || item.ParentSessionId != parent.Id || item.Status != clefpb.SubagentStatus_SUBAGENT_STATUS_RUNNING || p.Epoch != parent.Epoch {
		return errors.New("thread start changed")
	}
	model := fallbackStr(start.Model, item.Model)
	effort := start.Effort
	if start.Model == "" && effort == "" {
		effort = p.Effort
	}
	raw, err := json.Marshal(dispatchThreadInput{
		ThreadID: p.TargetSessionId, Title: item.Role, CLI: item.ToolId, Model: model, Effort: effort,
		Prompt: assignmentPrompt(item, start), UseWorktree: &p.UseWorktree,
	})
	if err != nil {
		return err
	}
	ctx = context.WithValue(ctx, approvedThreadKey{}, item)
	_, err = g.executeCoordinatorTool(ctx, parent.ProjectId, parent.Id, dispatchThreadTool, raw)
	return err
}

func (g *Gateway) dispatchApprovedThreads(ctx context.Context, run string, req *clefpb.SendPromptRequest) error {
	parent, err := g.activeSession(req.SessionId)
	if err != nil {
		return err
	}
	if !g.isProjectMainChatSession(parent) || !g.localProjectThread(parent) || g.dispatchRun(parent.Id) != run {
		return errors.New("project coordinator changed")
	}
	for _, start := range req.ThreadStarts {
		if err := g.dispatchApprovedThread(ctx, parent, run, start); err != nil {
			return err
		}
	}
	return nil
}
