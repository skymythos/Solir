import { handlePrediction, setPredictionPreference } from "./promptPrediction";
import { applyMarkup, checkAttachmentCapacity, decodeAttachment } from "./draftImages";
export { checkAttachmentCapacity, decodeAttachment } from "./draftImages";
import {
  ClefOp,
  UploadAttachmentRequestSchema,
  UploadAttachmentResponseSchema,
} from "@solir/protocol";
import type { StaveState } from "../state/types";
import { currentCoordination, projectExecutionMode } from "../types/projectExecution";
import { localProjectMain } from "../types/threadPanel";
import { sendCoordination } from "../clef/coordinationSettings";
import type { PendingAttachment } from "../types/composer";
import { editDraft, updateSessionView, canChangeMode } from "../state/sessionView";
import type { ParsedIntentRegistry, ParsedIntentByKind } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";

type ComposerHandlers = Pick<
  ParsedIntentRegistry,
  | "composer.setMode"
  | "composer.setRole"
  | "composer.markup"
  | "ui.showPredictions"
  | "composer.prediction"
  | "composer.references"
  | "composer.edit"
  | "composer.addAttachment"
  | "composer.removeAttachment"
  | "composer.uploadAttachment"
  | "composer.toggleSkill"
  | "composer.toggleMcp"
  | "composer.setQuote"
  | "composer.clearQuote"
>;

function resolveDefaultQuoteSource(role: "user" | "assistant"): string {
  if (role === "user") return "You";
  return "Solir";
}

function toggleItem(list: readonly string[], item: string): readonly string[] {
  const clean = item.trim();
  if (!clean) return list;
  if (list.includes(clean)) return list.filter((it) => it !== clean);
  return [...list, clean];
}

type Mode = ParsedIntentByKind<"composer.setMode">["mode"];

function applySelectedMode(ctx: ControllerContext, state: StaveState, mode: Mode) {
  const current = ctx.store.getState();
  if (
    current.sessionViewKey !== state.sessionViewKey ||
    current.composerMode !== state.composerMode
  )
    return;
  if (current.coordinationRequest?.status !== "ready" || projectExecutionMode(current) !== mode)
    return;
  if (canChangeMode(current, mode)) ctx.store.setState({ composerMode: mode });
}

async function persistMode(ctx: ControllerContext, mode: "coordinate" | "propose") {
  const state = ctx.store.getState();
  const config = currentCoordination(state);
  const saved = projectExecutionMode(state);
  if (!config || !saved) {
    if (mode === "propose") ctx.store.setState({ composerMode: mode });
    return;
  }
  if (state.coordinationRequest?.status !== "ready") return;
  if (saved === mode) return ctx.store.setState({ composerMode: mode });
  await sendCoordination(ctx, config.projectId, {
    kind: "project.coordinationMode",
    projectId: config.projectId,
    expectedRevision: config.revision,
    mode: (mode === "coordinate" && "automatic") || "manual",
  });
  applySelectedMode(ctx, state, mode);
}

function selectMode(ctx: ControllerContext, mode: Mode) {
  const state = ctx.store.getState();
  if (!canChangeMode(state, mode)) return;
  if ((mode === "coordinate" || mode === "propose") && localProjectMain(state))
    return persistMode(ctx, mode);
  ctx.store.setState({ composerMode: mode });
}

export function createComposerHandlers(ctx: ControllerContext): ComposerHandlers {
  return {
    "composer.setMode": ({ mode }) => selectMode(ctx, mode),
    "composer.setRole": ({ agentProfileId }) =>
      ctx.store.setState((state) => {
        if (state.composerSending || state.composerReview) return state;
        return { composerRoleId: agentProfileId };
      }),
    "composer.markup": (intent) => applyMarkup(ctx, intent),
    "ui.showPredictions": (intent) => setPredictionPreference(ctx, intent.enabled),
    "composer.prediction": (intent) => handlePrediction(ctx, intent),
    "composer.references": (intent) =>
      updateSessionView(ctx.store, intent.viewKey, (view) => {
        if (view.composerDraftNonce !== intent.nonce) return;
        return {
          composerDraft: intent.text ?? view.composerDraft,
          composerReferences: intent.references,
          composerDraftNonce: view.composerDraftNonce + 1,
        };
      }),
    "composer.edit": (intent) =>
      updateSessionView(ctx.store, intent.viewKey, (view) => {
        if (intent.sideChat) return { sideChatDraft: intent.text };
        return editDraft(view, intent.text);
      }),
    "composer.addAttachment": (intent) => {
      const clean = intent.path.trim();
      if (!clean) return;
      ctx.store.setState((s) => {
        if (s.composerAttachments.includes(clean)) return s;
        return { composerAttachments: [...s.composerAttachments, clean] };
      });
    },
    "composer.removeAttachment": (intent) => {
      ctx.store.setState((s) => {
        const composerPreviews = new Map(s.composerPreviews);
        composerPreviews.delete(intent.path);
        const pendingAttachments = new Map(s.pendingAttachments);
        pendingAttachments.delete(intent.path);
        return {
          composerAttachments: s.composerAttachments.filter((p) => p !== intent.path),
          composerPreviews,
          pendingAttachments,
        };
      });
    },
    "composer.uploadAttachment": (intent) =>
      runWithErrorToast(ctx, "Failed to upload attachment", () => uploadAttachment(ctx, intent)),
    "composer.toggleSkill": (intent) => {
      ctx.store.setState((s) => ({
        composerMountedSkills: toggleItem(s.composerMountedSkills, intent.name),
      }));
    },
    "composer.toggleMcp": (intent) => {
      const { composerMode, composerMountedMcps } = ctx.store.getState();
      const next = toggleItem(composerMountedMcps, intent.name);
      if (composerMode === "propose" && next.length > composerMountedMcps.length)
        return ctx.showToast(ctx.i18n.t("web:composer.proposalMcp"));
      if (next !== composerMountedMcps) ctx.store.setState({ composerMountedMcps: next });
    },
    "composer.setQuote": (intent) => {
      const sourceLabel = intent.sourceLabel ?? resolveDefaultQuoteSource(intent.role);
      ctx.store.setState((s) => {
        const nextNonce = s.composerQuoteNonce + 1;
        return {
          composerQuoteNonce: nextNonce,
          composerQuote: {
            blockId: intent.blockId,
            role: intent.role,
            sourceLabel,
            text: intent.text,
            nonce: nextNonce,
          },
        };
      });
    },
    "composer.clearQuote": () => {
      ctx.store.setState({ composerQuote: null });
    },
  };
}

async function uploadAttachment(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"composer.uploadAttachment">
) {
  const { filename, contentBase64, mediaType } = intent;
  const content = decodeAttachment(filename, contentBase64);
  const label = "draft:" + crypto.randomUUID() + "/" + filename;
  updateSessionView(ctx.store, intent.viewKey ?? ctx.store.getState().sessionViewKey, (view) => {
    checkAttachmentCapacity(view.pendingAttachments, view.composerAttachments.length, {
      filename,
      content,
    });
    const pendingAttachments = new Map(view.pendingAttachments);
    pendingAttachments.set(label, { filename, content });
    const composerPreviews = new Map(view.composerPreviews);
    if (mediaType && /^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(mediaType))
      composerPreviews.set(label, "data:" + mediaType + ";base64," + contentBase64);
    return {
      composerAttachments: [...view.composerAttachments, label],
      pendingAttachments,
      composerPreviews,
    };
  });
}

export async function uploadForSend(
  ctx: ControllerContext,
  state: { readonly pendingAttachments: ReadonlyMap<string, PendingAttachment> },
  sessionId: string,
  paths: readonly string[]
) {
  const references = [];
  for (const path of paths) {
    const file = state.pendingAttachments.get(path);
    if (!file && path.startsWith("draft:")) throw new Error("Reattach the missing file");
    if (!file) {
      references.push(path);
      continue;
    }
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_UPLOAD_ATTACHMENT,
      reqSchema: UploadAttachmentRequestSchema,
      reqInit: {
        sessionId,
        filename: file.filename,
        content: file.content,
      },
      resSchema: UploadAttachmentResponseSchema,
    });
    if (!res.path) throw new Error("Attachment was not accepted");
    references.push(res.path);
  }
  return references;
}
