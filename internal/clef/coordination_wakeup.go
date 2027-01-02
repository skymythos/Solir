package clef

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/SkyMythos-ai/skybot/internal/clef/orchestration"
	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"

	"github.com/SkyMythos-ai/skybot/internal/projects"
	"github.com/SkyMythos-ai/skybot/internal/sessionlog"
)

const (
	wakeEvidenceLimit = 48000
	maxWakeExcerpt    = 12000
)

func (g *Gateway) wakeChanges(w orchestration.Wake, report orchestration.Summary) ([]projects.DiffFile, bool) {
	child, err := g.requireProjectThread(w.ProjectID, report.ThreadID)
	if err != nil || child.GetParentSessionId() != w.ParentSessionID || g.checkEditRun(report) != nil {
		return nil, false
	}
	if child.WorkspaceId != "" {
		if child.WorkspaceId != workspaceOwnerID(g.sessionSnapshot(w.ParentSessionID)) {
			return nil, false
		}
		diff := g.workspaceDelivery(g.baseCtx, child, report.RunID)
		return diff.Files, diff.Complete
	}
	if child.GetWorktreePath() == "" || g.validateWorkspaceLocation(child) != nil {
		return nil, false
	}
	_, files := projects.CollectWorktreeDiff(g.baseCtx, child.GetWorktreePath(), child.GetBaseCommit())
	return files, true
}

func (g *Gateway) reviewEvidence(w orchestration.Wake) string {
	var out strings.Builder
	label := "Worktree"
	if parent := g.sessionSnapshot(w.ParentSessionID); parent != nil && g.selectedWorkspaceWave(parent, w) {
		label = "Turn"
		out.WriteString(orchestration.WorkspaceReviewLocation(workspaceOwnerID(parent) == g.projectMainSessionID(parent.ProjectId)))
	}
	for _, report := range w.Summaries {
		if !report.ExpectsChanges {
			continue
		}
		fmt.Fprintf(&out, "\n[%s evidence %s]\n", label, report.ThreadID)
		files, ok := g.wakeChanges(w, report)
		if !ok {
			out.WriteString("No verified changes available.\n")
			continue
		}

		budget := min(maxWakeExcerpt, wakeEvidenceLimit-out.Len())
		for _, file := range files {
			raw, err := json.Marshal(file)
			if err != nil || len(raw) > budget {
				out.WriteString("Partial evidence: remaining changes omitted.\n")
				break
			}
			out.Write(raw)
			out.WriteByte('\n')
			budget -= len(raw)
		}
	}
	return g.scrubber.ScrubString(out.String())
}

func (g *Gateway) submitCoordinatorWakeupTurn(parent, key string) error {
	if err := g.baseCtx.Err(); err != nil {
		return err
	}
	w, err := g.claimWake(parent, key)
	if err != nil || w.ID == "" {
		return err
	}
	if w.Stage == orchestration.WakeInspection {
		return g.publishInspection(w)
	}
	if err = g.ensureThreadReports(w); err != nil {
		return g.inspectWake(w, "Thread report could not be saved", err)
	}
	if w.Stage == orchestration.WakePaused {
		return g.reportAndSettle(w, w.Detail, false)
	}
	if w.Stage != orchestration.WakeClaimed || len(w.Summaries) == 0 {
		return g.inspectWake(w, "Missing result or wake identity", nil)
	}
	return g.processClaimedWake(w)
}

func (g *Gateway) processClaimedWake(w orchestration.Wake) error {
	parent := w.ParentSessionID
	verified := false
	err := g.runCoordinationTask(g.baseCtx, parent, func(ctx context.Context) error {
		if err := g.guardWake(w); err != nil {
			return err
		}
		if strings.HasPrefix(w.ParentRunID, repairRunPrefix) {
			return nil
		}
		current := g.sessionSnapshot(parent)
		v, err := g.waveVerification(current, w)
		if err != nil {
			return err
		}
		authority := g.scopedPermission(parent, w.ParentRunID, &clefpb.SendPromptRequest{SessionId: parent, ToolId: current.ToolId})
		ctx = context.WithValue(ctx, agentRunKey{}, authority)
		ctx = withLaunchGuard(ctx, func() error { return g.guardWake(w) })
		if v == nil {
			return g.reportWake(ctx, current, w)
		}
		verified = true
		if err = g.verifyDispatchedWave(ctx, v); err != nil {
			return err
		}
		w.Summaries = v.wave.Summaries
		return nil
	})
	return g.finishClaimedWake(w, verified, err)
}

func (g *Gateway) finishClaimedWake(w orchestration.Wake, verified bool, err error) error {
	if g.baseCtx.Err() != nil || g.uncertainWake(w) {
		return g.inspectWake(w, "Automatic work stopped before a reliable receipt was available", err)
	}
	if err != nil {
		return g.reportAndSettle(w, "Automatic review stopped. Review the completed threads directly. "+err.Error(), true)
	}
	if verified {
		if err = g.reportAndSettle(w, "Local verification passed. Review the verified change before merging.", false); err != nil {
			return err
		}
	} else if err = g.settleWake(w); err != nil {
		return err
	}
	g.advanceReviewedThreads(w)
	return nil
}

func (g *Gateway) guardWake(w orchestration.Wake) error {
	if err := g.guardOrigin(w.ParentSessionID, w.ParentRunID); err != nil {
		return err
	}
	if err := g.currentCoordinator(w.ProjectID, w.ParentSessionID, w.Epoch, w.Scope); err != nil {
		return err
	}
	g.asyncMu.Lock()
	defer g.asyncMu.Unlock()
	pending := g.ledger.Wake(w.ParentSessionID, w.ID)
	if pending == nil || pending.Stage != orchestration.WakeClaimed || pending.RunID != w.RunID {
		return errors.New("coordination receipt is no longer current")
	}
	if w.WaveDepth > min(w.WaveLimit, g.limitsFor(&g.ledger, w.ProjectID).Waves) {
		return errors.New("coordination limit reduced")
	}
	return nil
}

func (g *Gateway) ensureThreadReports(w orchestration.Wake) error {
	for _, summary := range w.Summaries {
		if summary.RunID == "" || summary.NeedsInspection {
			continue
		}
		if err := g.publishThreadCompletionNotice(w.ParentSessionID, summary); err != nil {
			return err
		}
	}
	return nil
}

func (g *Gateway) reportAndSettle(w orchestration.Wake, text string, failed bool) error {
	if err := g.recordNotice(orchestration.Notice{Session: w.ParentSessionID, ID: "result-" + w.ID, Text: text, Failed: failed}); err != nil {
		return g.inspectWake(w, "The final report is not confirmed", err)
	}
	return g.settleWake(w)
}

func (g *Gateway) reportWake(ctx context.Context, parent *clefpb.Session, w orchestration.Wake) error {
	prompt, err := w.ReviewPrompt()
	if err != nil {
		return err
	}
	req := &clefpb.SendPromptRequest{
		WorkspaceMode: "read", SessionId: parent.Id, ToolId: fallbackStr(parent.ToolId, "claude"),
		Prompt: g.scrubber.ScrubString(prompt), Model: parent.Model, Effort: parent.Effort,
	}
	return g.runWakeup(ctx, parent, w, w.RunID, req)
}

func (g *Gateway) runWakeup(ctx context.Context, parent *clefpb.Session, w orchestration.Wake, runID string, req *clefpb.SendPromptRequest) error {
	if _, busy := g.admissions.LoadOrStore(parent.Id, struct{}{}); busy {
		return errors.New("another turn is being prepared")
	}
	defer g.admissions.Delete(parent.Id)
	targets, err := g.reviewedWaveTargets(parent, w)
	if err != nil {
		return err
	}
	evidence := w
	if len(targets) > 0 {
		evidence.Summaries, _, err = g.partitionWaveReports(w, targets)
		if err != nil {
			return err
		}
	}
	req.Prompt += g.reviewEvidence(evidence)
	g.stageSparseWaveVerifiedChange(ctx, parent, evidence)
	return g.executeAgentTurnInternal(ctx, nil, runID, req, true)
}

func (g *Gateway) recordNotice(n orchestration.Notice) error {
	block, err := n.Append(g.cfg.Sessions, g.scrubber.ScrubString)
	if err != nil || block == nil {
		return err
	}
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_ITEM_COMPLETED, n.Session, block)
	return nil
}

func (g *Gateway) publishSystemNotice(sessionID, idSuffix, text string, isError bool) {
	if err := g.recordNotice(orchestration.Notice{Session: sessionID, ID: idSuffix, Text: text, Failed: isError}); err != nil {
		slog.Warn("record system notice", "sessionId", sessionID, "err", err)
	}
}

func (g *Gateway) publishThreadCompletionNotice(parent string, summary orchestration.Summary) error {
	detail := fallbackStr(summary.Error, fallbackStr(strings.Join(summary.ChangedFiles, ", "), summary.Status))
	return g.recordNotice(orchestration.Notice{
		Session: parent, ID: summary.RunID, Thread: summary.ThreadID, Tool: summary.CLI,
		Text:   fmt.Sprintf("%s · %s · %s", summary.ThreadID, summary.CLI, detail),
		Failed: summary.Status == sessionlog.RunFailed || summary.Error != "" && summary.Error != emptyDelivery,
	})
}
