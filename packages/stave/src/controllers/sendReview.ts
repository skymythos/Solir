import {
  ClefOp,
  GitStatusRequestSchema,
  GitStatusResponseSchema,
  PrepareHandoffResponseSchema,
  SendPromptRequestSchema,
} from "@solir/protocol";
import type { ControllerContext } from "./types";
import type { ParsedIntentByKind } from "../intents";
import { mapGitStatusResponse } from "../clef/workspaceOpsMappers";
import type { StaveState } from "../state/types";
import type { ComposerReview } from "../state/viewTypes";
import { uploadForSend } from "./composerController";
import { buildSendRequest } from "./sendDraft";

type Send = ParsedIntentByKind<"chat.send">;
function revision(state: StaveState, sid: string) {
  const session = state.sessions.find((s) => s.id === sid);
  return JSON.stringify([
    state.activeProjectId,
    state.sessionViewKey,
    session?.cli,
    session?.eventCount,
    session?.worktreePath,
    state.lastSeqBySession[sid],
  ]);
}

function canStart(ctx: ControllerContext, state: StaveState, sessionId: string) {
  if (sessionId && (state.streamingBySession[sessionId] || state.stopBySession[sessionId]))
    throw new Error(ctx.i18n.t("web:thread.waitTurn"));
  if ([...state.documents.values()].some((doc) => doc.draft !== undefined || doc.saving))
    throw new Error(ctx.i18n.t("web:files.finishEditing"));
}

function requiresHandoff(state: StaveState, intent: Send) {
  const session = state.sessions.find((s) => s.id === intent.sessionId);
  if (
    !session ||
    ((session.latestRun?.toolId || session.cli) === intent.cli && session.cli === intent.cli)
  )
    return false;
  return Boolean(session.eventCount || state.blockIdsBySession[session.id]?.length);
}

export function inspectSend(
  ctx: ControllerContext,
  state: StaveState,
  intent: Send,
  requireReview = false
): Promise<ComposerReview> | null {
  const sid = intent.sessionId;
  canStart(ctx, state, sid);
  const session = state.sessions.find((s) => s.id === sid);
  const handoff = requireReview || requiresHandoff(state, intent);
  const prepare = state.activeProjectId && state.composerMode === "write" && !session?.worktreePath;
  if (!prepare && !handoff) return null;
  return buildReview(ctx, state, intent, {
    handoff,
    prepare: Boolean(prepare),
    fromCli: session?.cli ?? "",
  });
}

async function buildReview(
  ctx: ControllerContext,
  state: StaveState,
  intent: Send,
  options: { handoff: boolean; prepare: boolean; fromCli: string }
): Promise<ComposerReview> {
  const { request } = buildSendRequest(state, intent);
  const { prepare } = options;
  let fromCli = options.fromCli;
  let handoff = "";
  let handoffRevision = "";
  let uploaded = request.attachments;
  if (options.handoff) {
    const preview = await prepareReview(ctx, state, intent, request);
    uploaded = preview.uploaded;
    handoff = preview.context;
    handoffRevision = preview.revision;
    fromCli = preview.sourceTool || fromCli;
  }
  const projectId = state.activeProjectId;
  let baseline = null;
  let baselineRevision = "";
  if (prepare && projectId) {
    const status = await ctx.clef.call({
      op: ClefOp.GIT_STATUS,
      reqSchema: GitStatusRequestSchema,
      reqInit: { projectId, inspectBaseline: true },
      resSchema: GitStatusResponseSchema,
    });
    baseline = mapGitStatusResponse(status);
    baselineRevision = status.baselineRevision;
    if (!baselineRevision || !baseline.isGitRepo) throw new Error("Invalid Git baseline");
  }
  return {
    id: crypto.randomUUID(),
    intent,
    fromCli,
    toCli: intent.cli,
    settings: JSON.stringify(request),
    revision: revision(state, intent.sessionId),
    handoff,
    handoffRevision,
    baseline,
    baselineRevision,
    mode: state.composerMode,
    role: state.composerRoleId,
    draftNonce: state.composerDraftNonce,
    attachments: uploaded,
  };
}

export function validateReview(
  ctx: ControllerContext,
  state: StaveState,
  review: ComposerReview,
  confirmation: ParsedIntentByKind<"composer.confirmSend">
) {
  const intent = review.intent;
  canStart(ctx, state, intent.sessionId);
  const { request } = buildSendRequest(state, intent);
  if (
    review.draftNonce !== state.composerDraftNonce ||
    review.mode !== state.composerMode ||
    review.role !== state.composerRoleId ||
    review.toCli !== state.selectedCli ||
    review.settings !== JSON.stringify(request) ||
    review.revision !== revision(state, intent.sessionId)
  )
    throw new Error(ctx.i18n.t("web:thread.draftChanged"));
  if (review.handoff && !confirmation.handoff.trim()) throw new Error("Handoff cannot be empty");
  if (
    confirmation.untracked.some(
      (p) => !review.baseline?.files.some((f) => f.untracked && f.path === p)
    )
  )
    throw new Error("Unexpected untracked file");
}

function reviewMode(state: StaveState) {
  if (!state.activeProjectId) return "discuss";
  return state.composerMode;
}

async function prepareReview(
  ctx: ControllerContext,
  state: StaveState,
  intent: Send,
  request: ReturnType<typeof buildSendRequest>["request"]
) {
  const uploaded = await uploadForSend(ctx, state, intent.sessionId, request.attachments);
  const preview = await ctx.clef.call({
    op: ClefOp.SESSION_PREPARE_HANDOFF,
    reqSchema: SendPromptRequestSchema,
    reqInit: {
      ...request,
      attachments: uploaded,
      verifyScriptSha256: intent.verifyScriptSha256,
      sessionId: intent.sessionId,
      workspaceMode: reviewMode(state),
      agentProfileId: state.composerRoleId,
    },
    resSchema: PrepareHandoffResponseSchema,
    timeoutMs: 15000,
  });

  if (!preview.revision || !preview.context.trim())
    throw new Error(ctx.i18n.t("web:thread.draftChanged"));
  return { ...preview, uploaded };
}
