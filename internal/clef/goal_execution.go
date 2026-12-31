package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"google.golang.org/protobuf/proto"
)

const maxReportedUsage = 1000000000

type submittedOutcome struct {
	id      string
	prompt  string
	elapsed int64
	usage   *clefpb.ContextUsage
	text    string
	err     error
}

func (g *Gateway) activeGoalPermit(sid string) *goalPermit {
	g.runStateMu.RLock()
	defer g.runStateMu.RUnlock()
	return g.sessionActivity[sid].goal
}

func (g *Gateway) suspendGoal(s *clefpb.Session, reason string) error {
	s.Goal.Status, s.Goal.Reason = goalPaused, reason
	s.Goal.StartedAtMs = 0
	return g.storeGoal(s, nil)
}

func (g *Gateway) runIdleGoal(ctx context.Context, conn *peerConn, sid, after string) error {
	permit := g.activeGoalPermit(sid)
	if permit == nil {
		return nil
	}
	s := g.sessionSnapshot(sid)
	if s == nil || s.Archived || s.GetGoal().GetStatus() != goalActive || s.Goal.RunId != "" {
		return nil
	}
	if len(g.orch.ListQueue(sid)) > 0 {
		return g.suspendGoal(s, "queue")
	}
	if _, busy := g.admissions.LoadOrStore(sid, struct{}{}); busy {
		return g.suspendGoal(s, "busy")
	}
	defer g.admissions.Delete(sid)
	if g.coordinationBusy(sid) || !g.goalAuthorized(conn, s, permit) || g.runSnapshot(sid).GetRunId() != after || g.turnInProgress(sid) {
		return g.suspendGoal(s, "changed")
	}
	return g.startGoalTurn(ctx, conn, s, permit)
}

func (g *Gateway) startGoalTurn(ctx context.Context, conn *peerConn, s *clefpb.Session, permit *goalPermit) error {
	sid, goal := s.Id, s.Goal
	in := proto.CloneOf(permit.target)
	in.Prompt = goal.Objective
	in.ExpectedRevision = s.Revision
	if _, err := g.prepareSessionSend(in); err != nil {
		return g.suspendGoal(s, "changed")
	}
	key := fmt.Sprintf("goal-%s-%d", sid, s.GoalVersion)
	display := context.WithValue(ctx, goalTurnKey{}, newGoalTurn(goal))
	receipt, err := g.sendLocalPrompt(display, conn, in, key, nil)
	if err != nil || receipt.GetRunId() == "" {
		return g.suspendGoal(s, "admission")
	}
	if len(permit.target.Attachments) > 0 || permit.role != permit.target.GetAgentProfileId() {
		next := proto.CloneOf(permit.target)
		next.Attachments, next.AttachmentNames = nil, nil
		permit = &goalPermit{scope: permit.scope, target: next, role: next.GetAgentProfileId()}
	}
	current := g.sessionSnapshot(sid)
	if current == nil {
		return historyChanged()
	}
	goal.RunId, goal.Epoch = receipt.RunId, current.Epoch
	goal.StartedAtMs = time.Now().UnixMilli()
	return g.storeGoal(s, permit)
}

func (g *Gateway) goalAuthorized(conn *peerConn, s *clefpb.Session, p *goalPermit) bool {
	if !localToolUser(conn) || !g.localThread(s) || s.Epoch != s.Goal.Epoch || s.PendingApproval {
		return false
	}
	if s.Goal.TokensUsed >= s.Goal.BudgetTokens || s.Goal.BudgetTokens <= 0 {
		return false
	}
	return p.role == s.AgentProfileId && p.scope == g.goalScope(conn, s, p.target)
}

func goalInstruction(goal *clefpb.SessionGoal) string {
	return fmt.Sprintf("Pursue the following user goal within the current permissions. Review progress in this chat, do the next useful work and verify it. The remaining budget is %d tokens. Do not request another turn for work you can finish now. End the response with one separate line: [goal-complete] if verified, [goal-blocked] if a user decision or unavailable resource is needed, or [goal-continue] if concrete work remains and progress was made.\n\n%s", goal.BudgetTokens-goal.TokensUsed, goal.Objective)
}

func goalConclusion(out submittedOutcome) (string, string) {
	if out.err != nil {
		if errors.Is(out.err, context.Canceled) {
			return "paused", "stopped"
		}
		if _, limited := adapters.IsRateLimitError(out.err); limited {
			return "usageLimited", "usage"
		}
		return "paused", "error"
	}
	text := strings.TrimSpace(out.text)
	last := strings.TrimSpace(text[strings.LastIndexByte(text, '\n')+1:])
	switch last {
	case "[goal-complete]":
		return "complete", ""
	case "[goal-blocked]":
		return "blocked", "blocked"
	case "[goal-continue]":
		if strings.TrimSpace(strings.TrimSuffix(text, last)) != "" {
			return "active", ""
		}
	}
	return "blocked", "stalled"
}

func chargeGoal(goal *clefpb.SessionGoal, out submittedOutcome) {
	goal.RunId = ""
	goal.StartedAtMs = 0
	goal.TimeUsedMs += max(out.elapsed, 0)
	used := out.usage.GetTotalTokens()
	if used > 0 {
		goal.TokensUsed += min(used, int64(maxReportedUsage))
	}
	if goal.Status != goalActive {
		return
	}
	if out.prompt == goal.Objective || out.err != nil {
		goal.Status, goal.Reason = goalConclusion(out)
	}
	if goal.Status == goalComplete || out.err != nil {
		return
	}
	if goal.TokensUsed >= goal.BudgetTokens {
		goal.Status, goal.Reason = goalBudgetLimited, "budget"
		return
	}
	if used <= 0 || out.usage.GetSource() == "estimated" {
		goal.Status, goal.Reason = goalPaused, "meter"
	}
}

func (g *Gateway) accountGoal(sid string, out submittedOutcome) error {
	s := g.sessionSnapshot(sid)
	if s == nil || s.Archived || s.Goal == nil {
		return nil
	}
	goal := s.Goal
	permit := g.activeGoalPermit(sid)
	if goal.RunId != out.id {
		if goal.Status == goalActive && out.err != nil {
			return g.suspendGoal(s, "stopped")
		}
		return nil
	}
	chargeGoal(goal, out)
	if goal.Status != goalActive {
		permit = nil
	}
	return g.storeGoal(s, permit)
}

func (g *Gateway) afterSubmittedTurn(conn *peerConn, sid string, out submittedOutcome) {
	if g.baseCtx.Err() != nil || g.orch == nil {
		return
	}
	defer g.lockQueue(sid)()
	if err := g.accountGoal(sid, out); err != nil {
		slog.Warn("goal accounting failed", "runId", out.id, "err", err)
		return
	}
	if out.err != nil {
		return
	}
	if !completedRun(g.runSnapshot(sid), out.id) {
		return
	}
	if err := g.advanceQueue(g.baseCtx, conn, sid, out.id); err != nil {
		slog.Warn("follow-up paused", "runId", out.id, "err", err)
	}
	if !completedRun(g.runSnapshot(sid), out.id) {
		return
	}
	if err := g.runIdleGoal(g.baseCtx, conn, sid, out.id); err != nil {
		slog.Warn("goal paused", "runId", out.id, "err", err)
	}
}
