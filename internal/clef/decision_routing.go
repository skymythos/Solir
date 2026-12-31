package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/SkyMythos-ai/skybot/internal/clef/models"
	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

func automaticDecisionPrompt(req *clefpb.SendPromptRequest) bool {
	if !dispatchMode(req.WorkspaceMode) || len(req.ThreadStarts) > 0 || len(req.Attachments) > 0 || req.HandoffConfirmed || req.ReplaceEventSeq != 0 || req.HandoffContext != "" {
		return false
	}
	text := strings.TrimSpace(req.Prompt)
	return text != "" && len(text) <= models.MessageLimit && !strings.HasPrefix(text, "/") && !strings.Contains(text, "solir://")
}

func (a agentRun) isDecisionOwner(run, sid string) bool {
	return a.peer != nil && isLocalIPCTransport(a.peer.peer.Transport) && a.parentRun == "" && a.repair == nil && a.run == run && a.root == sid
}

func (g *Gateway) decisionTurn(ctx context.Context, run string, req *clefpb.SendPromptRequest) bool {
	a, _ := ctx.Value(agentRunKey{}).(agentRun)
	if !automaticDecisionPrompt(req) || turnGoal(ctx).instruction != "" || !a.isDecisionOwner(run, req.SessionId) {
		return false
	}
	parent := g.sessionSnapshot(req.SessionId)
	return parent != nil && g.dispatchCoordinator(parent) && g.dispatchRun(parent.Id) == run && !g.manualWorkspace(parent) && !g.strictRun(parent.Id) && g.runPermissionCurrent(a, parent.Id)
}

func (g *Gateway) routingCandidates(parent *clefpb.Session, run, message string) (models.ThreadInput, bool) {
	children := g.coordinatorThreads(parent.ProjectId, parent.Id)
	if len(children) == 0 || len(children) > models.Candidates {
		return models.ThreadInput{}, false
	}
	slices.SortFunc(children, func(a, b *clefpb.Session) int { return strings.Compare(a.Id, b.Id) })
	revision := g.proposalRevision(parent)
	rows := make([]models.ThreadChoice, 0, len(children))
	for _, s := range children {
		c, ok := g.routingChoice(g.sessionSnapshot(s.Id), parent, run)
		if !ok {
			return models.ThreadInput{}, false
		}
		rows = append(rows, c)
	}
	return models.NewThreadInput(parent.Id, run, revision, message, rows), true
}

func (g *Gateway) routingScope(child, parent *clefpb.Session) bool {
	return child.ParentSessionId == parent.Id && child.ProjectId == parent.ProjectId && child.GetGoal().GetStatus() != goalActive && g.visibleCoordinatorChild(child, parent.Id)
}

func (g *Gateway) routingChoice(child, parent *clefpb.Session, run string) (models.ThreadChoice, bool) {
	if child == nil || parent == nil || !g.routingScope(child, parent) {
		return models.ThreadChoice{}, false
	}
	prev := g.cfg.Sessions.History(child.Id).Latest
	if prev.Status != sessionlog.RunDone || prev.Tool != child.ToolId || (prev.Mode != "read" && prev.Mode != "write") {
		return models.ThreadChoice{}, false
	}
	write := prev.Mode == "write"
	if err := g.validateReuseThreadEligibility(parent.Id, child, orchestration.Assignment{ThreadID: child.Id, ParentRunID: run, UseWorktree: write}); err != nil {
		return models.ThreadChoice{}, false
	}
	title := g.decisionText(child.Title, models.LabelLimit)
	if title == "" {
		return models.ThreadChoice{}, false
	}
	return models.ThreadChoice{ID: child.Id, Revision: g.proposalRevision(child), Title: title, Write: write}, true
}

func (g *Gateway) routeDecision(ctx context.Context, r models.Request, input models.ThreadInput, req *clefpb.SendPromptRequest) (string, error) {
	ev, c := g.decisions.ChooseThread(ctx, r, input)
	defer func() { g.decisions.Record(ev) }()
	if c.ID == "" {
		return "", ctx.Err()
	}
	if !g.decisionCurrent(r) || !g.decisionTurn(ctx, input.Run, req) || ctx.Err() != nil {
		ev.Status, ev.Failed = models.StatusStale, true
		return "", ctx.Err()
	}
	parent := g.sessionSnapshot(input.Parent)
	current, ok := g.routingChoice(g.sessionSnapshot(c.ID), parent, input.Run)
	if !ok || current != c || input.Revision != g.proposalRevision(parent) {
		ev.Status, ev.Failed = models.StatusStale, true
		return "", nil
	}
	raw, err := json.Marshal(orchestration.AssignmentInput{ThreadID: c.ID, Prompt: req.Prompt, UseWorktree: &c.Write})
	if err != nil {
		return "", err
	}
	ctx = context.WithValue(ctx, coordinatorRequestKey{}, input.Run)
	ctx = context.WithValue(ctx, decisionChoiceKey{}, decisionSelection{c, r, input.Revision})
	result, err := g.executeCoordinatorTool(ctx, r.Scope, input.Parent, dispatchThreadTool, raw)
	if err != nil || len(result.Content) == 0 {
		ev.Status, ev.Failed = models.StatusRejected, true
		return "", errors.Join(err, errors.New("could not continue the selected thread"))
	}
	ev.Status = models.StatusReused
	title := strings.NewReplacer("[", "(", "]", ")", "\n", " ", "\r", " ").Replace(c.Title)
	return fmt.Sprintf("Continued [%s](solir://thread/%s).", title, c.ID), nil
}

type decisionChoiceKey struct{}

type decisionSelection struct {
	models.ThreadChoice
	request        models.Request
	parentRevision string
}

func (g *Gateway) dispatchWithDecisions(ctx context.Context, conn *peerConn, run, block string, req *clefpb.SendPromptRequest) (parsedCLIOutput, bool, error) {
	if a, ok := ctx.Value(agentRunKey{}).(agentRun); ok && a.repair != nil && a.parentRun == "" && dispatchMode(req.WorkspaceMode) {
		return g.dispatchRepair(ctx, a.repair, req, run)
	}
	if !g.decisionTurn(ctx, run, req) {
		return g.dispatchAgentTurnBackend(ctx, conn, run, block, req)
	}
	parent := g.sessionSnapshot(req.SessionId)
	message := g.decisionText(req.Prompt, models.MessageLimit)
	if parent == nil || message == "" {
		return g.dispatchAgentTurnBackend(ctx, conn, run, block, req)
	}
	return g.dispatchDecisionTurn(ctx, conn, run, block, req, parent, message)
}

func (g *Gateway) dispatchDecisionTurn(ctx context.Context, conn *peerConn, run, block string, req *clefpb.SendPromptRequest, parent *clefpb.Session, message string) (parsedCLIOutput, bool, error) {
	r := g.decisionFor(parent.ProjectId, models.ThreadRouting)
	if r.Mode == "" {
		return g.coordinatorWithHints(ctx, conn, run, block, req, parent, message)
	}
	input, ok := g.routingCandidates(parent, run, message)
	if ok && r.Mode == models.Shadow {
		finish := g.decisions.ShadowRouting(g.baseCtx, g.asyncWG.Go, r, input)
		out, streaming, err := g.coordinatorWithHints(ctx, conn, run, block, req, parent, message)
		finish(err == nil && ctx.Err() == nil)
		return out, streaming, err
	}
	if ok && r.Mode == models.Active {
		text, err := g.routeDecision(ctx, r, input, req)
		if err != nil || text != "" {
			return parsedCLIOutput{Text: text}, false, err
		}
	}
	return g.coordinatorWithHints(ctx, conn, run, block, req, parent, message)
}

func (g *Gateway) coordinatorWithHints(ctx context.Context, conn *peerConn, run, block string, req *clefpb.SendPromptRequest, parent *clefpb.Session, message string) (parsedCLIOutput, bool, error) {
	if !g.decisionTurn(ctx, run, req) {
		return g.dispatchAgentTurnBackend(ctx, conn, run, block, req)
	}
	hints := g.decisionHints(ctx, parent, message)
	if err := ctx.Err(); err != nil {
		return parsedCLIOutput{}, false, err
	}
	if len(hints) > 0 && g.decisionTurn(ctx, run, req) {
		req = proto.CloneOf(req)
		req.Prompt = combinePromptSections(strings.Join(hints, "\n"), req.Prompt)
	}
	return g.dispatchAgentTurnBackend(ctx, conn, run, block, req)
}

func (g *Gateway) recheckDecisionChoice(ctx context.Context, child *clefpb.Session, parent string, p orchestration.Assignment, c decisionSelection) error {
	owner := g.sessionSnapshot(parent)
	if owner == nil || c.request.Mode != models.Active || !g.decisionCurrent(c.request) || !g.dispatchCoordinator(owner) || owner.ProjectId != c.request.Scope || g.manualWorkspace(owner) || g.strictRun(parent) {
		return errors.New("decision authority changed before dispatch")
	}
	if !g.selectionCurrent(ctx, owner, p.ParentRunID, c) {
		return errors.New("decision origin changed before dispatch")
	}
	s := g.sessionSnapshot(child.Id)
	if ctx.Err() != nil || p.ParentRunID != g.dispatchRun(parent) || !g.selectedThreadCurrent(c, s, parent, p) {
		return errors.New("thread changed during decision admission")
	}
	return nil
}

func (g *Gateway) selectionCurrent(ctx context.Context, owner *clefpb.Session, run string, c decisionSelection) bool {
	a, _ := ctx.Value(agentRunKey{}).(agentRun)
	if c.request.Scenario == models.PRReview {
		return a.repair != nil && a.repair.request == c.request && a.repair.grant.bound.SessionId == c.ID && g.currentRepair(a.repair, false) == nil
	}
	return c.request.Scenario == models.ThreadRouting && a.isDecisionOwner(run, owner.Id) && g.runPermissionCurrent(a, owner.Id) && g.proposalRevision(owner) == c.parentRevision
}

func (g *Gateway) selectedThreadCurrent(c decisionSelection, s *clefpb.Session, parent string, p orchestration.Assignment) bool {
	return s != nil && !s.Archived && !s.PendingApproval && s.ParentSessionId == parent && s.ProjectId == c.request.Scope && c.ID == s.Id && p.ThreadID == s.Id && c.Write == p.UseWorktree && g.proposalRevision(s) == c.Revision
}
