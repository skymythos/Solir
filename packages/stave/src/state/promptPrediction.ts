import {
  goalStatus,
  turnStatus,
  CapabilityMode,
  type CLIRuntimeInfo,
  type SessionSummary,
} from "@solir/protocol";
import { matchesActiveModel } from "../types/runtimeModels";
import { supportsAgentFeature } from "./conversationSelectors";
import type { StaveState } from "./types";

function nativeRuntime(agent: CLIRuntimeInfo) {
  return (
    agent.enabled && agent.found && agent.capabilities?.promptPrediction === CapabilityMode.NATIVE
  );
}

export function hasPredictionRuntime(s: StaveState) {
  return s.clis.some(nativeRuntime);
}

export function allowNativePrediction(s: StaveState, cli: string) {
  if (!s.showPredictions || s.collaborationMode === "plan" || s.selectedCli !== cli) return false;
  if (!s.clis.some((agent) => agent.id === cli && nativeRuntime(agent))) return false;
  return supportsAgentFeature(s, "promptPrediction");
}

function hasDraftContext(s: StaveState) {
  return [
    s.composerDraft,
    s.composerQuote,
    s.composerReferences.length,
    s.composerAttachments.length,
    s.pendingAttachments.size,
    s.composerMountedSkills.length,
    s.composerMountedMcps.length,
    s.ideEnabled,
    s.unifiedAnnotations.length,
  ].some(Boolean);
}

function composerAvailable(s: StaveState) {
  if (!s.activeSessionId || s.activeTab !== "chat" || !allowNativePrediction(s, s.selectedCli))
    return false;
  if (hasDraftContext(s)) return false;
  const id = s.activeSessionId;
  return ![
    s.isStreaming,
    s.composerSending,
    s.composerReview,
    s.goalSheet,
    s.activeApprovalModalId,
    s.pendingReceipts[id],
    s.queuedBySession[id]?.length,
    s.pendingUserInputBySession[id],
  ].some(Boolean);
}

function canContinue(s: StaveState, session: SessionSummary) {
  if (session.cli !== s.selectedCli || (session.agentProfileId ?? "") !== s.composerRoleId)
    return false;
  if (session.goal?.status === goalStatus.active || session.pendingApproval) return false;
  return matchesActiveModel(
    s.selectedModel,
    session.agentCapabilities?.currentModel || session.model
  );
}

export function predictionSource(s: StaveState) {
  if (!composerAvailable(s)) return;
  const session = s.sessions.find((row) => row.id === s.activeSessionId);
  if (!session || session.archived || (session.projectId || null) !== s.activeProjectId) return;
  if (!canContinue(s, session)) return;
  const run = session.latestRun;
  if (!run || run.status !== turnStatus.done || !run.runId) return;
  return sourceForTurn(s, session, run);
}

function sourceForTurn(
  s: StaveState,
  session: SessionSummary,
  run: NonNullable<SessionSummary["latestRun"]>
) {
  if (run.error || run.toolId !== session.cli || run.sessionId !== session.id) return;
  if (s.prediction?.status === "dismissed" && s.prediction.runId === run.runId) return;
  const target = JSON.stringify([
    s.sessionViewKey,
    session.id,
    session.epoch,
    session.revision,
    session.goalVersion,
    run.runId,
    run.acceptedSeq.toString(),
    s.activeProjectId,
    s.selectedCli,
    s.selectedModel,
    s.selectedEffort,
    s.permissionMode,
    s.composerRoleId,
    s.composerMode,
    session.sandboxProfileId,
    s.sandbox?.activeProfileId,
  ]);
  return { target, runId: run.runId, sessionId: session.id, epoch: session.epoch };
}

export function predictionTarget(s: StaveState) {
  return predictionSource(s)?.target;
}

export function visiblePrediction(s: StaveState) {
  const hint = s.prediction;
  if (
    hint?.status === "ready" &&
    hint.expiresAt > Date.now() &&
    hint.target === predictionTarget(s)
  )
    return hint;
  return;
}
