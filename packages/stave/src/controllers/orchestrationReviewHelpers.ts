import {
  acknowledgeNotes,
  deliverReviewBatch,
  saveReviewNote,
  type ReviewBatch,
} from "./reviewNotes";
import {
  AttentionAckRequestSchema,
  AttentionAckResponseSchema,
  ClefOp,
  SessionSteerRequestSchema,
  SessionSteerResponseSchema,
  type InlineDiffReviewNote,
} from "@solir/protocol";
import { parseNonEmptyTrimmed } from "../types/values";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { clearUnreadEntry } from "../state/orchestrationState";
import type { ChatHandlers } from "./chatController";
import { runWithErrorToast, type ControllerContext } from "./types";

type OrchestrationReviewHandlers = Pick<
  ParsedIntentRegistry,
  | "review.addDiffNote"
  | "review.removeDiffNote"
  | "review.clearDiffNotes"
  | "review.deliverNotes"
  | "worktree.dismissRecoveryNotice"
  | "attention.ackSession"
>;

function formatNoteLocation(note: InlineDiffReviewNote): string {
  if (note.lineNumber === null) return note.filePath;
  let lines = String(note.lineNumber);
  if (note.lineStart && note.lineStart !== note.lineNumber) lines = note.lineStart + "-" + lines;
  const location = note.filePath + ":" + lines;
  if (note.side === "old") return location + " (original)";
  return location;
}

function formatSingleReviewNote(note: InlineDiffReviewNote, index: number): string {
  const header = `${index + 1}. \`${formatNoteLocation(note)}\``;
  const trimmedLine = note.lineText.trim();
  if (!trimmedLine) {
    return `${header}\n   ${note.comment}`;
  }
  const excerpt = trimmedLine
    .split("\n")
    .map((line) => "   > `" + line.replaceAll("`", "\\`") + "`")
    .join("\n");
  return `${header}\n${excerpt}\n   ${note.comment}`;
}

export function formatReviewNotesPrompt(
  notes: readonly InlineDiffReviewNote[],
  summaryPrompt?: string
): string {
  const intro = summaryPrompt ?? "Please address the following inline diff review notes:";
  const body = notes.map(formatSingleReviewNote).join("\n\n");
  return `${intro}\n\n${body}`;
}

function formatNoteCountLabel(count: number): string {
  if (count === 1) return "1 review note";
  return `${count} review notes`;
}

function clearProjectReviewNotes(ctx: ControllerContext, projectId: string): void {
  ctx.store.setState((s) => ({
    reviewNotesByProjectId: {
      ...s.reviewNotesByProjectId,
      [projectId]: [],
    },
  }));
}

async function deliverNotesWhileStreaming(
  ctx: ControllerContext,
  payload: ReviewBatch
): Promise<void> {
  const { intent, formattedPrompt, notes, idempotencyKey } = payload;
  await runWithErrorToast(ctx, "Failed to deliver review notes", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_STEER,
      reqSchema: SessionSteerRequestSchema,
      reqInit: {
        sessionId: intent.sessionId,
        prompt: formattedPrompt,
      },
      resSchema: SessionSteerResponseSchema,
      idempotencyKey,
    });
    if (!res.queuedInstead && !res.delivered)
      throw new Error("Review delivery was not acknowledged");
    acknowledgeNotes(ctx.store, payload);
    const label = formatNoteCountLabel(notes.length);
    if (res.queuedInstead) {
      ctx.showToast(`Queued ${label}`);
      return;
    }
    ctx.showToast(`Delivered ${label}`);
  });
}

async function deliverNotesViaChat(
  ctx: ControllerContext,
  chatHandlers: ChatHandlers,
  payload: ReviewBatch
): Promise<void> {
  const { intent, formattedPrompt, notes, idempotencyKey } = payload;
  const state = ctx.store.getState();
  const prompt = parseNonEmptyTrimmed(formattedPrompt);
  const cli = parseNonEmptyTrimmed(state.selectedCli);
  const parsedKey = parseNonEmptyTrimmed(idempotencyKey);
  if (!prompt || !cli || !parsedKey) return;
  await chatHandlers["chat.send"]({
    kind: "chat.send",
    isolated: true,
    sessionId: intent.sessionId,
    prompt,
    cli,
    idempotencyKey: parsedKey,
  });
  if (!ctx.store.getState().processedIdempotencyKeys[parsedKey]) return;
  acknowledgeNotes(ctx.store, payload);
  ctx.showToast(`Delivered ${formatNoteCountLabel(notes.length)}`);
}

function handleAttentionAck(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"attention.ackSession">
): void {
  ctx.store.setState((s) => {
    const nextUnread = clearUnreadEntry(s.unreadBySession, intent.sessionId);
    if (nextUnread === s.unreadBySession) return s;
    return { unreadBySession: nextUnread };
  });
  void ctx.clef
    .call({
      op: ClefOp.ATTENTION_ACK,
      reqSchema: AttentionAckRequestSchema,
      reqInit: { sessionId: intent.sessionId, sourceDeviceId: "" },
      resSchema: AttentionAckResponseSchema,
    })
    .then((res) => {
      const dismissedAt = Number(res.dismissedAtUnixMs);
      const targetSessionId = res.sessionId || intent.sessionId;
      if (!targetSessionId || dismissedAt <= 0) return;
      ctx.store.setState((s) => {
        const prevAt = s.dismissedAttentionAtMs[targetSessionId] ?? 0;
        if (dismissedAt <= prevAt) return s;
        return {
          dismissedAttentionAtMs: {
            ...s.dismissedAttentionAtMs,
            [targetSessionId]: dismissedAt,
          },
        };
      });
    })
    .catch(() => null);
}

export function createOrchestrationReviewHandlers(
  ctx: ControllerContext,
  chatHandlers: ChatHandlers
): OrchestrationReviewHandlers {
  return {
    "review.addDiffNote": (intent) => saveReviewNote(ctx.store, intent),
    "review.removeDiffNote": (intent) => {
      ctx.store.setState((s) => {
        const prev = s.reviewNotesByProjectId[intent.projectId] ?? [];
        return {
          reviewNotesByProjectId: {
            ...s.reviewNotesByProjectId,
            [intent.projectId]: prev.filter((item) => item.id !== intent.noteId),
          },
        };
      });
    },
    "review.clearDiffNotes": (intent) => {
      clearProjectReviewNotes(ctx, intent.projectId);
    },
    "review.deliverNotes": async (intent) => {
      const state = ctx.store.getState();
      const notes = state.reviewNotesByProjectId[intent.projectId] ?? [];
      if (notes.length === 0) {
        ctx.showToast("No review notes queued");
        return;
      }
      const payload: ReviewBatch = {
        intent,
        formattedPrompt: formatReviewNotesPrompt(notes, intent.summaryPrompt),
        notes,
        viewKey: state.sessionViewKey,
        idempotencyKey: "review-notes-" + globalThis.crypto.randomUUID(),
      };
      await deliverReviewBatch(ctx.store, payload, () => {
        if (state.streamingBySession[intent.sessionId])
          return deliverNotesWhileStreaming(ctx, payload);
        return deliverNotesViaChat(ctx, chatHandlers, payload);
      });
    },
    "worktree.dismissRecoveryNotice": () => {
      ctx.store.setState({ worktreeRecoveryNotice: null });
    },
    "attention.ackSession": (intent) => handleAttentionAck(ctx, intent),
  };
}
