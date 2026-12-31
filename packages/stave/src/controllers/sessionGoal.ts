import { draftPrompt } from "../state/composerReferences";
import {
  ClefOp,
  SessionGoalRequestSchema,
  SessionSchema,
  type SessionSummary,
} from "@solir/protocol";
import { mapSession } from "../clef/mappers";
import { resolvedTargetLocation } from "../state/connectorSelectors";
import type { StaveState } from "../state/types";
import { updateSessionView } from "../state/sessionView";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { resolveComposerSession } from "./connectorSendHelper";
import { uploadForSend } from "./composerController";
import {
  assertTargetModel,
  composerMcps,
  clearSentDraft,
  attachmentNames,
  formatPromptWithQuote,
} from "./sendDraft";
import { showErrorToast, type ControllerContext } from "./types";

type GoalIntent = ParsedIntentByKind<"session.goal">;

function goalMode(
  session: SessionSummary | undefined,
  requested: GoalIntent["sheet"]
): NonNullable<StaveState["goalSheet"]>["mode"] {
  if (!session?.goal) return "set";
  if (!requested || requested === "set") return "replace";
  return requested;
}

function showGoal(
  state: StaveState,
  session: SessionSummary | undefined,
  requested: GoalIntent["sheet"]
) {
  const mode = goalMode(session, requested);
  const goal = session?.goal;
  let objective = goal?.objective ?? "";
  if (mode === "set" || mode === "replace") {
    const userText = state.composerDraft
      .trim()
      .replace(/^\/goal(?:\s|$)/, "")
      .trim();
    objective = draftPrompt(userText, state.composerReferences).trim();
  }
  return {
    mode,
    objective,
    budgetTokens: Number(goal?.budgetTokens ?? 50000n),
    version: session?.goalVersion ?? 0,
    draftNonce: state.composerDraftNonce,
  };
}

function applyResult(ctx: ControllerContext, item: SessionSummary) {
  ctx.store.setState((s) => ({
    sessions: s.sessions.map((old) => {
      if (
        old.id !== item.id ||
        old.epoch > item.epoch ||
        (old.goalVersion ?? 0) > (item.goalVersion ?? 0)
      )
        return old;
      return { ...old, goal: item.goal, goalVersion: item.goalVersion };
    }),
  }));
}

function goalTarget(s: StaveState, attachments: string[]) {
  let workspaceMode = s.composerMode;
  if (!s.activeProjectId) workspaceMode = "discuss";
  if (workspaceMode === "coordinate" || workspaceMode === "workspace") workspaceMode = "propose";
  return {
    toolId: s.selectedCli,
    model: s.selectedModel,
    effort: s.selectedEffort,
    workspaceMode,
    agentProfileId: s.composerRoleId,
    collaborationMode: s.collaborationMode,
    mountedSkills: [...s.composerMountedSkills],
    mountedMcps: (workspaceMode === "propose" && []) || composerMcps(s),
    attachments,
    attachmentNames: attachmentNames(s, s.composerAttachments),
  };
}

type Submission = { key: string; sessionId: string; objective: string; start: boolean };
async function submitGoal(
  ctx: ControllerContext,
  state: StaveState,
  intent: GoalIntent,
  submission: Submission
) {
  const { key, sessionId, objective, start } = submission;
  let attachments: string[] = [];
  if (state.composerAttachments.length && start)
    attachments = await uploadForSend(ctx, state, sessionId, [...state.composerAttachments]);
  const current = ctx.store.getState();
  const session = current.sessions.find((x) => x.id === sessionId);
  if (!session || current.sessionViewKey !== key || current.goalSheet !== state.goalSheet) return;
  const target = goalTarget(state, attachments);
  if (start) assertTargetModel(ctx, sessionId, target, true);
  const result = mapSession(
    await ctx.clef.call({
      op: ClefOp.SESSION_GOAL,
      reqSchema: SessionGoalRequestSchema,
      resSchema: SessionSchema,
      reqInit: {
        sessionId,
        action: intent.action,
        expectedVersion: BigInt(intent.version ?? 0),
        expectedEpoch: BigInt(session.epoch),
        budgetTokens: BigInt(intent.budget ?? 0),
        objective,
        target,
      },
    })
  );
  if (result.id !== sessionId) throw new Error("Goal destination changed");
  return result;
}
function clearObjective(
  ctx: ControllerContext,
  state: StaveState,
  result: SessionSummary,
  submission: Submission
) {
  if (
    !submission.start ||
    state.goalSheet?.draftNonce !== state.composerDraftNonce ||
    result.goal?.reason
  )
    return;
  clearSentDraft(ctx.store, state, submission.key);
}
function local(state: StaveState, session?: SessionSummary) {
  return resolvedTargetLocation(state).env === "local" && !session?.sshHostId && !session?.archived;
}

async function saveGoal(ctx: ControllerContext, intent: GoalIntent, state: StaveState) {
  let key = state.sessionViewKey;
  const start = intent.action === "set" || intent.action === "replace";
  let objective = intent.objective ?? "";
  if (start) objective = formatPromptWithQuote(objective, state.composerQuote);
  ctx.store.setState({ goalBusy: true });
  try {
    const bound = await resolveComposerSession(ctx, key, objective);
    key = bound.key;
    const { sessionId } = bound;
    const submission = { key, sessionId, objective, start };
    const result = await submitGoal(ctx, state, intent, submission);
    if (!result) return;
    applyResult(ctx, result);
    clearObjective(ctx, state, result, submission);
    updateSessionView(ctx.store, key, () => ({ goalSheet: undefined }));
  } catch (err) {
    const sheet = state.goalSheet;
    if (sheet) updateSessionView(ctx.store, key, () => ({ goalSheet: { ...sheet, failed: true } }));
    showErrorToast(ctx, err, ctx.i18n.t("web:goal.failed"));
  } finally {
    updateSessionView(ctx.store, key, () => ({ goalBusy: false }));
  }
}

export function controlGoal(ctx: ControllerContext, intent: GoalIntent) {
  const state = ctx.store.getState();
  if (state.goalBusy) return;
  if (intent.action === "cancel") return ctx.store.setState({ goalSheet: undefined });
  const session = state.sessions.find((x) => x.id === state.activeSessionId);
  if (!local(state, session)) return ctx.showToast(ctx.i18n.t("web:goal.local"));
  if (intent.action === "show")
    return ctx.store.setState({ goalSheet: showGoal(state, session, intent.sheet) });
  if ((session?.goalVersion ?? 0) !== intent.version)
    return ctx.showToast(ctx.i18n.t("web:goal.changed"));
  if (!session && intent.action !== "set") return;
  return saveGoal(ctx, intent, state);
}
