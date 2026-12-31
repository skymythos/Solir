package clef

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"google.golang.org/protobuf/proto"
)

const (
	maxGoalRunes  = 12000
	maxGoalTokens = 10000000
)

const (
	goalPaused        = "paused"
	goalActive        = "active"
	goalComplete      = "complete"
	goalBudgetLimited = "budgetLimited"
	goalClear         = "clear"
	goalSet           = "set"
	goalReplace       = "replace"
	goalEdit          = "edit"
	goalResume        = "resume"
	goalPause         = "pause"
)

type goalPermit struct {
	target *clefpb.SendPromptRequest
	role   string
	scope  [32]byte
}

func stopGoal(sess *clefpb.Session, reason string) {
	goal := sess.GetGoal()
	if goal == nil {
		return
	}
	active := goal.Status == goalActive
	if !active && goal.RunId == "" {
		return
	}
	if active {
		goal.Status = goalPaused
		goal.Reason = reason
	}
	goal.RunId = ""
	goal.StartedAtMs = 0
	sess.GoalVersion++
}

func (g *Gateway) goalProfileScope(id string) string {
	g.stateMu.RLock()
	defer g.stateMu.RUnlock()
	role := g.profiles[id]
	if role == nil {
		return ""
	}
	return fmt.Sprintf("%q", []string{role.Id, role.Name, role.Role, role.DefaultToolId, role.SystemPrompt})
}

func (g *Gateway) goalScope(conn *peerConn, s *clefpb.Session, r *clefpb.SendPromptRequest) [32]byte {
	key := fmt.Appendf(nil, "%q/%d/%d/%d", []string{s.Id, s.ProjectId, s.WorktreePath, s.Branch, s.WorktreeMode, g.goalProfileScope(r.GetAgentProfileId()),
		r.ToolId, r.Model, r.Effort, r.GetAgentProfileId(), r.WorkspaceMode, g.receiver(r), g.permissionFor(conn, r).mode}, g.currentPermissionMode(), g.effectivePermissionMode(s.Id), g.guardian.SecurityRevision())
	if g.cfg.Policy != nil {
		policy := g.cfg.Policy.Snapshot()
		key = fmt.Appendf(key, "/%#v/%#v/%t", policy.PathGrants, policy.DomainRules, policy.SandboxAutoAllow)
	}
	return sha256.Sum256(key)
}

func (g *Gateway) bindGoalAttachments(s *clefpb.Session, in, target *clefpb.SendPromptRequest) error {
	if len(in.GetAttachments()) == 0 {
		return nil
	}
	if g.turnInProgress(s.Id) || len(g.orch.ListQueue(s.Id)) > 0 {
		return errors.New("finish this turn before starting a goal with attachments")
	}
	if err := g.checkPromptAttachments(s, in.Attachments); err != nil {
		return err
	}
	target.Attachments = in.Attachments
	target.AttachmentNames = g.attachmentLabels(in.AttachmentNames, len(in.Attachments))
	return nil
}

func (g *Gateway) permitGoal(conn *peerConn, s *clefpb.Session, in *clefpb.SendPromptRequest) (*goalPermit, error) {
	target := &clefpb.SendPromptRequest{
		SessionId: s.Id, ToolId: in.GetToolId(), Model: in.GetModel(), Effort: in.GetEffort(), WorkspaceMode: in.GetWorkspaceMode(),
		AgentProfileId: new(in.GetAgentProfileId()), MountedSkills: in.GetMountedSkills(), MountedMcps: in.GetMountedMcps(), CollaborationMode: in.GetCollaborationMode(),
	}
	if err := g.bindGoalAttachments(s, in, target); err != nil {
		return nil, err
	}
	if target.ToolId == "" {
		target.ToolId, target.Model, target.Effort = s.ToolId, s.Model, s.Effort
	}
	if target.WorkspaceMode == "" {
		target.WorkspaceMode = sideMode(s)
	}
	if dispatchMode(target.WorkspaceMode) || target.ToolId == "" {
		return nil, errors.New("select a local agent to pursue a goal")
	}
	if target.WorkspaceMode == "write" {
		if _, err := g.localToolCopy(s.ProjectId, s.Id); err != nil {
			return nil, err
		}
	}
	if err := g.validateTurnSelection(target, s); err != nil {
		return nil, err
	}
	if err := g.checkPreviousDestination(s, target); err != nil {
		return nil, err
	}
	if model := magpieModel(target.ToolId); model != "" {
		target.Model = model
	}
	return &goalPermit{target: target, role: s.AgentProfileId, scope: g.goalScope(conn, s, target)}, nil
}

func (g *Gateway) opSessionGoal(ctx context.Context, conn *peerConn, req *clefpb.RpcRequest) (proto.Message, error) {
	if !localToolUser(conn) {
		return nil, nativeHostRequired("changing a goal requires the local user")
	}
	var in clefpb.SessionGoalRequest
	if err := proto.Unmarshal(req.Payload, &in); err != nil {
		return nil, err
	}
	if !isSingleSafeSegment(in.SessionId) || g.cfg.Sessions == nil || g.orch == nil {
		return nil, historyChanged()
	}
	unlock := g.lockQueue(in.SessionId)
	defer unlock()
	return g.updateGoal(ctx, conn, &in)
}

func (g *Gateway) updateGoal(ctx context.Context, conn *peerConn, in *clefpb.SessionGoalRequest) (*clefpb.Session, error) {
	s, err := g.activeSession(in.SessionId)
	if err != nil {
		return nil, err
	}
	if !g.localThread(s) || s.Epoch != in.ExpectedEpoch || s.GoalVersion != in.ExpectedVersion {
		return nil, historyChanged()
	}
	if err := g.changeGoal(s, in); err != nil {
		return nil, err
	}
	var permit *goalPermit
	if s.Goal.GetStatus() == goalActive {
		permit, err = g.permitGoal(conn, s, in.Target)
		if err != nil {
			return nil, err
		}
	}
	if err = g.storeGoal(s, permit); err != nil {
		return nil, err
	}
	if permit != nil && !g.turnInProgress(s.Id) {
		if err := g.runIdleGoal(ctx, conn, s.Id, g.runSnapshot(s.Id).GetRunId()); err != nil {
			return nil, err
		}
	}
	return g.sessionSnapshot(s.Id), nil
}

func (g *Gateway) changeGoal(s *clefpb.Session, in *clefpb.SessionGoalRequest) error {
	if in.Action == goalClear {
		s.Goal = nil
		return nil
	}
	if in.Action == goalSet || in.Action == goalReplace || in.Action == goalEdit {
		return g.editGoal(s, in)
	}
	if s.Goal == nil || s.Goal.Status == goalComplete {
		return historyChanged()
	}
	switch in.Action {
	case goalResume:
		if s.Goal.TokensUsed >= s.Goal.BudgetTokens || s.Goal.Status == goalActive {
			return historyChanged()
		}
		s.Goal.Status = goalActive
		s.Goal.Reason = ""
		s.Goal.Epoch = s.Epoch
		s.Goal.StartedAtMs = 0
	case goalPause:
		s.Goal.Status = goalPaused
		s.Goal.Reason = "user"
		s.Goal.StartedAtMs = 0
	case goalComplete:
		s.Goal.Status = goalComplete
		s.Goal.Reason = "user"
		s.Goal.StartedAtMs = 0
	default:
		return errors.New("invalid goal action")
	}
	return nil
}

func (g *Gateway) editGoal(s *clefpb.Session, in *clefpb.SessionGoalRequest) error {
	name := strings.TrimSpace(in.Objective)
	if name == "" || utf8.RuneCountInString(name) > maxGoalRunes || g.scrubber.ScrubString(name) != name {
		return errors.New("invalid or sensitive goal")
	}
	if in.BudgetTokens < 1 || in.BudgetTokens > maxGoalTokens {
		return errors.New("invalid token budget")
	}
	if (s.Goal == nil) != (in.Action == goalSet) {
		return historyChanged()
	}
	goal := &clefpb.SessionGoal{Objective: name, Status: goalActive, BudgetTokens: in.BudgetTokens, Epoch: s.Epoch}
	if in.Action == goalEdit {
		goal.RunId = s.Goal.RunId
		goal.TimeUsedMs = s.Goal.TimeUsedMs
		goal.TokensUsed = s.Goal.TokensUsed
		goal.Status = goalPaused
		if goal.TokensUsed >= goal.BudgetTokens {
			goal.Status = goalBudgetLimited
		}
	}
	s.Goal = goal
	return nil
}

func (g *Gateway) storeGoal(s *clefpb.Session, permit *goalPermit) error {
	if err := g.commitGoal(s, permit); err != nil {
		return err
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, s.Id, g.sessionSnapshot(s.Id))
	return nil
}

func (g *Gateway) commitGoal(s *clefpb.Session, permit *goalPermit) error {
	g.persistMu.Lock()
	defer g.persistMu.Unlock()
	if permit != nil && g.coordinationBusy(s.Id) {
		return errors.New("finish or inspect coordinated work before starting a goal")
	}
	g.stateMu.Lock()
	current := g.sessionsMeta[s.Id]
	if current == nil || current.Archived || current.GoalVersion != s.GoalVersion {
		g.stateMu.Unlock()
		return historyChanged()
	}
	next := proto.CloneOf(current)
	next.Goal = proto.CloneOf(s.Goal)
	next.GoalVersion++
	next.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	g.sessionsMeta[s.Id] = next
	g.stateMu.Unlock()
	err := g.writePersistedStateLocked()
	if err != nil {
		g.stateMu.Lock()
		stopGoal(g.sessionsMeta[s.Id], "storage")
		g.stateMu.Unlock()
		permit = nil
	}
	g.runStateMu.Lock()
	activity := g.sessionActivity[s.Id]
	activity.goal = permit
	g.sessionActivity[s.Id] = activity
	g.runStateMu.Unlock()
	return err
}
