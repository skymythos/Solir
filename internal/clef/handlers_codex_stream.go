package clef

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	clefpb "github.com/SkyMythos-ai/skybot/internal/clef/pb"
	"github.com/SkyMythos-ai/skybot/internal/identifier"
	"github.com/SkyMythos-ai/skybot/internal/runtime/adapters"
	"github.com/SkyMythos-ai/skybot/internal/sandbox"
	"github.com/SkyMythos-ai/skybot/internal/tools"
)

const maxBlockSuffixBytes = 32

const maxRateLimitFailoverRetries = 3

func (g *Gateway) shouldUseStructuredAdapter(toolID string) bool {
	if g.toolExecHook != nil || g.adapters == nil {
		return false
	}
	return g.adapters.TierForTool(toolID) == adapters.TierStructured
}

func (g *Gateway) runStructuredTurn(
	ctx context.Context,
	conn *peerConn,
	runID, mainBlockID string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, error) {
	sessionID, toolID := sendReq.GetSessionId(), sendReq.GetToolId()
	projectID := g.sessionSnapshot(sessionID).GetProjectId()
	for attempt := 0; attempt <= maxRateLimitFailoverRetries; attempt++ {
		attemptBlockID := structuredAttemptBlockID(mainBlockID, attempt)
		out, streamed, profileID, runErr := g.executeStructuredAttempt(
			ctx, conn, projectID, runID, attemptBlockID, sendReq,
		)
		rl, isRL := adapters.IsRateLimitError(runErr)
		if !isRL {
			return out, streamed, runErr
		}
		if !g.handleRateLimitFailover(sessionID, toolID, profileID, rl, sendReq.GetWorkspaceMode() == "" && attempt < maxRateLimitFailoverRetries) {
			return out, streamed, runErr
		}
	}
	return parsedCLIOutput{}, false, errors.New("rate limit failover retries exhausted")
}

func structuredAttemptBlockID(mainBlockID string, attempt int) string {
	if attempt <= 0 {
		return mainBlockID
	}
	return fmt.Sprintf("%s-retry-%d", mainBlockID, attempt)
}

func (g *Gateway) executeStructuredAttempt(
	ctx context.Context,
	conn *peerConn,
	projectID, runID, mainBlockID string,
	sendReq *clefpb.SendPromptRequest,
) (parsedCLIOutput, bool, string, error) {
	sessionID, toolID := sendReq.GetSessionId(), sendReq.GetToolId()
	turnReq, err := g.prepareTurnRequest(ctx, runID, sendReq)
	if err != nil {
		return parsedCLIOutput{Text: g.scrubber.ScrubString(err.Error())}, false, "", err
	}

	bridge := newStructuredStreamBridge(
		g,
		ctx,
		conn,
		sessionID,
		projectID,
		runID,
		toolID,
		sendReq.GetModel(),
		mainBlockID,
	)

	authority, _ := ctx.Value(agentRunKey{}).(agentRun)
	bridge.agentMode = authority.mode
	bridge.workDir = turnReq.WorkDir
	bridge.readOnly = turnReq.ReadOnly || sendReq.GetWorkspaceMode() != "write"
	res, runErr := g.adapters.RunTurn(ctx, turnReq, bridge.handleEvent)
	if runErr == nil && res.Thread != nil {
		g.recordNativeThread(sessionID, runID, res.Thread)
	}
	if runErr == nil && turnReq.Prediction != adapters.PredictionOff && res.Predict != nil {
		g.offerPrediction(sendReq, runID, res.Predict)
	}
	bridge.finish()
	profileID := fallbackStr(turnReq.ExecSpecBase.ProfileID, "default")
	usage := buildStructuredContextUsage(toolID, res, sendReq.GetModel())
	text := res.Text
	emittedErr := bridge.didEmitError()
	if text == "" && runErr != nil && !emittedErr {
		text = runErr.Error()
	}
	return parsedCLIOutput{Text: text, Usage: usage}, bridge.didStreamText() || emittedErr, profileID, runErr
}

func (g *Gateway) handleRateLimitFailover(
	sessionID, toolID, profileID string,
	rl *adapters.RateLimitError,
	retriesRemaining bool,
) bool {
	if g.cfg.Policy == nil || rl == nil {
		return false
	}
	normTool := strings.ToLower(strings.TrimSpace(toolID))
	exhaustedID := fallbackStr(profileID, g.activeSandboxProfileID())
	nowUnix := time.Now().UTC().Unix()
	snap := g.cfg.Policy.Snapshot()
	resetAtUnix := resolveRateLimitResetUnix(nowUnix, rl, snap.DefaultCooldownSeconds)
	scrubbedMsg := g.scrubber.ScrubString(rl.RawMessage)

	if err := g.cfg.Policy.MarkProfileCooldown(exhaustedID, resetAtUnix, scrubbedMsg); err != nil {
		slog.Debug("mark profile cooldown skipped", "profileId", exhaustedID, "err", err)
	}
	exhaustedName := exhaustedID
	if meta, ok := g.cfg.Policy.ProfileByID(exhaustedID); ok && meta.Name != "" {
		exhaustedName = meta.Name
	}

	nextMeta, hasCandidate := g.selectHealthyFailoverProfile(normTool, exhaustedID, nowUnix)
	updatedSnap := g.cfg.Policy.Snapshot()
	autoSwitchEnabled := updatedSnap.AutoSwitchByTool[normTool]
	autoSwitched := autoSwitchEnabled && hasCandidate && retriesRemaining

	notice := &clefpb.RateLimitHitNotice{
		SessionId:            sessionID,
		ToolId:               normTool,
		ExhaustedProfileId:   exhaustedID,
		ExhaustedProfileName: exhaustedName,
		ResetAtUnix:          resetAtUnix,
		AutoSwitchEnabled:    autoSwitchEnabled,
		AutoSwitched:         autoSwitched,
		Message:              scrubbedMsg,
	}
	if hasCandidate {
		notice.NextCandidateProfileId = nextMeta.ID
		notice.NextCandidateProfileName = nextMeta.Name
	}
	g.publishSandboxSettingsUpdate()
	g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_RATE_LIMIT_HIT, sessionID, notice)
	if !autoSwitched {
		return false
	}

	if g.adapters != nil {
		g.adapters.DropSession(sessionID)
	}
	if updatedSess, ok := g.setSessionSandboxProfile(sessionID, nextMeta.ID); ok {
		g.savePersistedState()
		g.publishSync(clefpb.SyncTopic_SYNC_TOPIC_SESSIONS, clefpb.SyncDeltaOp_SYNC_DELTA_OP_SESSION_UPDATED, sessionID, updatedSess)
	}
	return true
}

func (g *Gateway) selectHealthyFailoverProfile(toolID, excludeProfileID string, nowUnix int64) (sandbox.ProfileMeta, bool) {
	layout, err := g.cfg.Policy.Layout()
	if toolID == "agy" {
		return sandbox.ProfileMeta{}, false
	}
	requiresAuth := sandbox.HasAuthSpecForTool(toolID)
	isAuth := func(candidateID string) bool {
		if !requiresAuth {
			return true
		}
		if err != nil || layout == nil {
			return false
		}
		return layout.HasProfileAuth(candidateID, toolID)
	}
	return g.cfg.Policy.SelectNextHealthyProfile(toolID, excludeProfileID, nowUnix, isAuth)
}

func resolveRateLimitResetUnix(nowUnix int64, rl *adapters.RateLimitError, defaultCooldownSec int) int64 {
	if rl != nil && rl.ResetAtUnix > nowUnix {
		return rl.ResetAtUnix
	}
	if rl != nil && rl.RetryAfter > 0 {
		secs := max(int64(rl.RetryAfter/time.Second), int64(1))
		return nowUnix + secs
	}
	cooldown := defaultCooldownSec
	if cooldown <= 0 {
		cooldown = sandbox.DefaultProfileCooldownSeconds
	}
	return nowUnix + int64(cooldown)
}

func buildStructuredContextUsage(toolID string, res adapters.TurnResult, fallbackModel string) *clefpb.ContextUsage {
	total := res.InputTokens + res.OutputTokens
	if total <= 0 {
		return nil
	}
	model := strings.TrimSpace(res.Model)
	if model == "" {
		model = strings.TrimSpace(fallbackModel)
	}
	window := res.ContextWindow
	if window <= 0 {
		window = tools.ContextWindowForModel(toolID, model)
	}
	return &clefpb.ContextUsage{
		InputTokens:      res.InputTokens,
		CachedTokens:     res.CacheReadTokens,
		CacheWriteTokens: res.CacheWriteTokens,
		OutputTokens:     res.OutputTokens,
		TotalTokens:      total,
		ContextWindow:    window,
		Model:            model,
		Cli:              toolID,
		Source:           "reported",
		CostUsd:          res.CostUSD,
	}
}

func sanitizeCodexBlockSuffix(raw string, seq int) string {
	cleaned := identifier.Segment(strings.TrimSpace(raw), '_')
	if cleaned == "" {
		return fmt.Sprintf("%d", seq)
	}
	if len(cleaned) > maxBlockSuffixBytes {
		return cleaned[:maxBlockSuffixBytes]
	}
	return cleaned
}
