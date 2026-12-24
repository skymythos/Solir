import {
  ClefOp,
  UploadAttachmentRequestSchema,
  UploadAttachmentResponseSchema,
} from "@solir/protocol";
import { refreshProjectConfigQuiet } from "./workspaceOpsController";
import type { PendingAttachment } from "../state/viewTypes";
import { updateSessionView } from "../state/sessionView";
import type { ParsedIntentRegistry, ParsedIntentByKind } from "../intents";
import { runWithErrorToast, type ControllerContext } from "./types";

type ComposerHandlers = Pick<
  ParsedIntentRegistry,
  | "composer.setMode"
  | "composer.setRole"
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

function decodeBase64ToBytes(rawBase64: string): Uint8Array {
  const binary = atob(rawBase64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function createComposerHandlers(ctx: ControllerContext): ComposerHandlers {
  return {
    "composer.setMode": ({ mode }) => {
      const state = ctx.store.getState();
      if (state.composerSending || state.composerReview) return;
      ctx.store.setState({ composerMode: mode });
      if (mode === "coordinate" && state.activeProjectId)
        return refreshProjectConfigQuiet(ctx, state.activeProjectId);
    },
    "composer.setRole": ({ agentProfileId }) =>
      ctx.store.setState((state) => {
        if (state.composerSending || state.composerReview) return state;
        return { composerRoleId: agentProfileId };
      }),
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
        return { composerDraft: intent.text, composerDraftNonce: view.composerDraftNonce + 1 };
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
      ctx.store.setState((s) => ({
        composerMountedMcps: toggleItem(s.composerMountedMcps, intent.name),
      }));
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

export function decodeAttachment(filename: string, contentBase64: string) {
  const maxBytes = 5 * 1024 * 1024;
  if (contentBase64.length > Math.ceil(maxBytes / 3) * 4)
    throw new Error(filename + " exceeds 5 MiB");
  const content = decodeBase64ToBytes(contentBase64);
  if (content.byteLength > maxBytes) throw new Error(filename + " exceeds 5 MiB");
  return content;
}

export function checkAttachmentCapacity(
  files: ReadonlyMap<string, PendingAttachment>,
  count: number,
  file: PendingAttachment
) {
  const size = [...files.values()].reduce(
    (total, item) => total + item.content.byteLength,
    file.content.byteLength
  );
  if (count >= 5 || size > 10 * 1024 * 1024)
    throw new Error(file.filename + " exceeds the 5 file or 10 MiB limit");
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
