import {
  ClefOp,
  UploadAttachmentRequestSchema,
  UploadAttachmentResponseSchema,
} from "@solir/protocol";
import type { ParsedIntentRegistry } from "../intents";
import { runWithErrorToast, type ControllerContext } from "./types";

type ComposerHandlers = Pick<
  ParsedIntentRegistry,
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
  const commaIdx = rawBase64.indexOf(",");
  let clean = rawBase64;
  if (commaIdx !== -1 && rawBase64.slice(0, commaIdx).includes("base64")) {
    clean = rawBase64.slice(commaIdx + 1);
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function createComposerHandlers(ctx: ControllerContext): ComposerHandlers {
  return {
    "composer.addAttachment": (intent) => {
      const clean = intent.path.trim();
      if (!clean) return;
      ctx.store.setState((s) => {
        if (s.composerAttachments.includes(clean)) return s;
        return { composerAttachments: [...s.composerAttachments, clean] };
      });
    },
    "composer.removeAttachment": (intent) => {
      ctx.store.setState((s) => ({
        composerAttachments: s.composerAttachments.filter((p) => p !== intent.path),
      }));
    },
    "composer.uploadAttachment": (intent) =>
      runWithErrorToast(ctx, "Failed to upload attachment", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SESSION_UPLOAD_ATTACHMENT,
          reqSchema: UploadAttachmentRequestSchema,
          reqInit: {
            sessionId: ctx.store.getState().activeSessionId || "default",
            filename: intent.filename,
            content: decodeBase64ToBytes(intent.contentBase64),
          },
          resSchema: UploadAttachmentResponseSchema,
        });
        if (!res.path) return;
        ctx.store.setState((s) => {
          if (s.composerAttachments.includes(res.path)) return s;
          return { composerAttachments: [...s.composerAttachments, res.path] };
        });
      }),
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
