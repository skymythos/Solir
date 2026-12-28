import type { SessionSummary } from "@solir/protocol";
import { modelAvailable } from "../types/runtimeModels";
import { parseNonEmptyTrimmed } from "../types/values";
import type { ControllerContext } from "./types";
import { allowNativePrediction } from "../state/promptPrediction";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { optimisticUserBlockId } from "./userBlockReconcile";
import { updateSessionView } from "../state/sessionView";
import type { ComposerQuote, StaveState, StaveStoreApi } from "../state/types";

export function formatPromptWithQuote(
  prompt: string,
  quote: Pick<ComposerQuote, "text"> | null
): string {
  if (!quote) return prompt;
  const quotedLines = quote.text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  return `${quotedLines}\n\n${prompt}`;
}

function sendRuntime(state: StaveState, sessionId: string, useSelection = true) {
  const target = state.sessions.find((s) => s.id === sessionId);
  if (!useSelection || sessionId !== state.activeSessionId)
    return {
      model: target?.model ?? "",
      effort: target?.effort ?? "",
      collaborationMode: "default" as const,
    };
  return {
    model: state.selectedModel,
    effort: state.selectedEffort,
    collaborationMode: state.collaborationMode,
  };
}

export function attachmentNames(state: StaveState, refs: readonly string[]) {
  return refs.map((ref) => state.pendingAttachments.get(ref)?.filename ?? "");
}

export function buildSendRequest(state: StaveState, intent: ParsedIntentByKind<"chat.send">) {
  const useComposer = state.activeSessionId === intent.sessionId && !intent.isolated;
  const { model, effort, collaborationMode } = sendRuntime(state, intent.sessionId);
  let prompt: string = intent.prompt;
  let attachments: readonly string[] = [];
  let skills: readonly string[] = [];
  let mcps: readonly string[] = [];
  if (useComposer) {
    prompt = formatPromptWithQuote(prompt, state.composerQuote);
    attachments = state.composerAttachments;
    skills = state.composerMountedSkills;
    mcps = state.composerMountedMcps;
  }
  const request = {
    prompt,
    toolId: intent.cli,
    allowPrediction: useComposer && allowNativePrediction(state, intent.cli),
    model: intent.model ?? model,
    effort: intent.effort ?? effort,
    collaborationMode,
    attachments: [...(intent.attachments ?? attachments)],
    attachmentNames: attachmentNames(state, intent.attachments ?? attachments),
    mountedSkills: [...(intent.mountedSkills ?? skills)],
    mountedMcps: [...(intent.mountedMcps ?? mcps)],
  };
  return { request, useComposer };
}

export function clearSentDraft(store: StaveStoreApi, sent: StaveState, key = sent.sessionViewKey) {
  updateSessionView(store, key, (view) => {
    if (
      sent.composerDraftNonce !== view.composerDraftNonce ||
      sent.composerQuote !== view.composerQuote ||
      sent.composerAttachments !== view.composerAttachments
    )
      return;
    return {
      composerReferences: [],
      composerDraft: "",
      composerDraftNonce: view.composerDraftNonce + 1,
      composerQuote: null,
      composerAttachments: [],
      composerPreviews: new Map(),
      pendingAttachments: new Map(),
    };
  });
}

export function rollbackSend(store: StaveStoreApi, sessionId: string, key: string) {
  const blockId = optimisticUserBlockId(key);
  store.setState((state) => {
    const processedIdempotencyKeys = { ...state.processedIdempotencyKeys };
    delete processedIdempotencyKeys[key];
    if (!state.blocksById[blockId]) return { processedIdempotencyKeys };
    const blocksById = { ...state.blocksById };
    delete blocksById[blockId];
    const ids = state.blockIdsBySession[sessionId] ?? [];
    const descriptors = state.blockDescriptorsBySession[sessionId] ?? [];
    return {
      processedIdempotencyKeys,
      blocksById,
      blockIdsBySession: {
        ...state.blockIdsBySession,
        [sessionId]: ids.filter((id) => id !== blockId),
      },
      blockDescriptorsBySession: {
        ...state.blockDescriptorsBySession,
        [sessionId]: descriptors.filter((d) => d.id !== blockId),
      },
    };
  });
}

export function assertTargetModel(
  ctx: ControllerContext,
  sessionId: string,
  request: Pick<ReturnType<typeof buildSendRequest>["request"], "toolId" | "model" | "effort">,
  composer: boolean
) {
  if (composer && !modelAvailable(ctx.store.getState(), sessionId, request.toolId, request))
    throw new Error(ctx.i18n.t("web:composer.modelUnavailable"));
}

function revisionMode(s: StaveState, session: SessionSummary) {
  if (!session.projectId) return "discuss";
  const mode = s.composerMode;
  if (mode === "coordinate" || mode === "propose") return "read";
  if (mode === "write" && !session.worktreePath) return "read";
  return mode;
}
export function revisionRequest(
  s: StaveState,
  item: StaveState["historyActions"][string],
  session: SessionSummary
) {
  const toolId = parseNonEmptyTrimmed(session.cli);
  if (!toolId) throw new Error("Missing session runtime");
  const { model, effort } = sendRuntime(
    s,
    session.id,
    item.mode === "retry" && s.selectedCli === toolId
  );
  return {
    prompt: item.text.trim(),
    allowPrediction: allowNativePrediction(s, toolId),
    toolId,
    model,
    effort,
    attachments: [...(s.blocksById[item.blockId]?.meta?.attachments ?? [])],
    attachmentNames: [...(s.blocksById[item.blockId]?.meta?.attachmentNames ?? [])],
    mountedSkills: [],
    mountedMcps: [],
    collaborationMode: s.collaborationMode,
    workspaceMode: revisionMode(s, session),
    agentProfileId: session.agentProfileId,
    expectedRevision: item.revision,
    replaceBlockId: item.blockId,
    replaceEventSeq: BigInt(item.eventSeq),
    keepResponses: item.mode === "retry",
  };
}
