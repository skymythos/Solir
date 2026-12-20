import {
  ClefOp,
  GitStatusRequestSchema,
  GitStatusResponseSchema,
  ProjectMemoryRequestSchema,
  ProjectMemoryResponseSchema,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
} from "@solir/protocol";
import type { ControllerContext } from "./types";
import type { ParsedIntentByKind } from "../intents";
import { mapGitStatusResponse } from "../clef/workspaceOpsMappers";
import type { StaveState } from "../state/types";
import type { ComposerReview } from "../state/viewTypes";
import { buildSendRequest } from "./sendDraft";

type Send = ParsedIntentByKind<"chat.send">;
function snippets(state: StaveState, sid: string) {
  const session = state.sessions.find((s) => s.id === sid);
  const ids = state.blockIdsBySession[sid] ?? [];
  const blocks = ids
    .map((id) => state.blocksById[id])
    .filter(
      (b) => b?.kind === "text" && b.content && (b.role === "user" || b.role === "assistant")
    );
  const initial = blocks.find((b) => b?.role === "user");
  const recent = blocks
    .slice(-6)
    .filter((b) => b !== initial)
    .map((b) => b?.role + ": " + b?.content.slice(-1200));
  return [
    "Thread: " + (session?.title || sid),
    "First loaded request: " + (initial?.content.slice(0, 1600) ?? "Not in loaded history"),
    "Recent user and assistant excerpts (not a full transcript):",
    ...recent,
  ].join("\n");
}

async function brief(ctx: ControllerContext, state: StaveState, sid: string, history: string) {
  const projectId = state.activeProjectId;
  if (!projectId) return history;
  const session = state.sessions.find((s) => s.id === sid);
  const project = state.projects.find((p) => p.id === projectId);
  const role = state.employees.find((p) => p.id === state.composerRoleId);
  const [memory, diff] = await Promise.all([
    ctx.clef.call({
      op: ClefOp.PROJECT_MEMORY_GET,
      reqSchema: ProjectMemoryRequestSchema,
      reqInit: { projectId },
      resSchema: ProjectMemoryResponseSchema,
    }),
    ctx.clef.call({
      op: ClefOp.PROJECT_DIFF,
      reqSchema: ProjectDiffRequestSchema,
      reqInit: { projectId, sessionId: sid },
      resSchema: ProjectDiffResponseSchema,
    }),
  ]);
  const files = diff.files.slice(0, 30).map((f) => f.path);
  return [
    history,
    "Role: " + (role?.name || "None"),
    "Working directory before handoff: " + (session?.worktreePath || project?.dir || "Unknown"),
    "Changed files (up to 30): " + (files.join(", ") || "None reported"),
    "Project decisions (context only, up to 4000 characters):",
    memory.content.slice(0, 4000) || "None",
  ].join("\n");
}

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
  if (!session || session.cli === intent.cli) return false;
  return Boolean(session.eventCount || state.blockIdsBySession[session.id]?.length);
}

export function inspectSend(
  ctx: ControllerContext,
  state: StaveState,
  intent: Send
): Promise<ComposerReview> | null {
  const sid = intent.sessionId;
  canStart(ctx, state, sid);
  const session = state.sessions.find((s) => s.id === sid);
  const handoff = requiresHandoff(state, intent);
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
  const { prepare, fromCli } = options;
  let handoff = "";
  if (options.handoff) {
    handoff = snippets(state, intent.sessionId);
    if (state.composerMode !== "discuss")
      handoff = await brief(ctx, state, intent.sessionId, handoff);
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
    prompt: request.prompt,
    settings: JSON.stringify(request),
    revision: revision(state, intent.sessionId),
    handoff,
    baseline,
    baselineRevision,
    mode: state.composerMode,
    role: state.composerRoleId,
    draftNonce: state.composerDraftNonce,
    attachments: request.attachments,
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
