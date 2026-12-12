import {
  AttentionAckRequestSchema,
  AttentionAckResponseSchema,
  ClefOp,
  SessionSteerRequestSchema,
  SessionSteerResponseSchema,
  type InlineDiffReviewNote,
} from "@solir/protocol";
import {
  parseNonEmptyTrimmed,
  type ParsedIntentByKind,
  type ParsedIntentRegistry,
} from "../intents";
import { clearUnreadEntry } from "../state/store";
import type { ChatHandlers } from "./chatController";
import { runWithErrorToast, type ControllerContext } from "./types";

export type OrchestrationReviewHandlers = Pick<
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
  return `${note.filePath}:${note.lineNumber}`;
}

function formatSingleReviewNote(note: InlineDiffReviewNote, index: number): string {
  const header = `${index + 1}. \`${formatNoteLocation(note)}\``;
  const trimmedLine = note.lineText.trim();
  if (!trimmedLine) {
    return `${header}\n   ${note.comment}`;
  }
  return `${header}\n   > \`${trimmedLine}\`\n   ${note.comment}`;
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

interface DeliverNotesPayload {
  readonly intent: ParsedIntentByKind<"review.deliverNotes">;
  readonly formattedPrompt: string;
  readonly noteCount: number;
  readonly idempotencyKey: string;
}

async function deliverNotesWhileStreaming(
  ctx: ControllerContext,
  payload: DeliverNotesPayload
): Promise<void> {
  const { intent, formattedPrompt, noteCount, idempotencyKey } = payload;
  await runWithErrorToast(ctx, "Failed to deliver review notes", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_STEER,
      reqSchema: SessionSteerRequestSchema,
      reqInit: {
        sessionId: intent.sessionId,
        prompt: formattedPrompt,
        idempotencyKey,
      },
      resSchema: SessionSteerResponseSchema,
      idempotencyKey,
    });
    clearProjectReviewNotes(ctx, intent.projectId);
    const label = formatNoteCountLabel(noteCount);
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
  payload: DeliverNotesPayload
): Promise<void> {
  const { intent, formattedPrompt, noteCount, idempotencyKey } = payload;
  const state = ctx.store.getState();
  const prompt = parseNonEmptyTrimmed(formattedPrompt);
  const cli = parseNonEmptyTrimmed(state.selectedCli);
  const parsedKey = parseNonEmptyTrimmed(idempotencyKey);
  if (!prompt || !cli || !parsedKey) return;
  const prevToast = state.toastMessage;
  await chatHandlers["chat.send"]({
    kind: "chat.send",
    sessionId: intent.sessionId,
    prompt,
    cli,
    idempotencyKey: parsedKey,
  });
  if (ctx.store.getState().toastMessage !== prevToast) return;
  clearProjectReviewNotes(ctx, intent.projectId);
  ctx.showToast(`Delivered ${formatNoteCountLabel(noteCount)}`);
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
  let localSeq = 0;
  const nextSeq = () => {
    localSeq += 1;
    return localSeq;
  };

  return {
    "review.addDiffNote": (intent) => {
      const note: InlineDiffReviewNote = {
        id: `rev-${Date.now()}-${nextSeq()}`,
        projectId: intent.projectId,
        filePath: intent.filePath,
        lineNumber: intent.lineNumber,
        lineText: intent.lineText,
        comment: intent.comment,
        createdAt: new Date().toISOString(),
      };
      ctx.store.setState((s) => {
        const prev = s.reviewNotesByProjectId[intent.projectId] ?? [];
        return {
          reviewNotesByProjectId: {
            ...s.reviewNotesByProjectId,
            [intent.projectId]: [...prev, note],
          },
        };
      });
    },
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
      const payload: DeliverNotesPayload = {
        intent,
        formattedPrompt: formatReviewNotesPrompt(notes, intent.summaryPrompt),
        noteCount: notes.length,
        idempotencyKey: `review-notes-${Date.now()}-${nextSeq()}`,
      };
      if (state.streamingBySession[intent.sessionId]) {
        await deliverNotesWhileStreaming(ctx, payload);
        return;
      }
      await deliverNotesViaChat(ctx, chatHandlers, payload);
    },
    "worktree.dismissRecoveryNotice": () => {
      ctx.store.setState({ worktreeRecoveryNotice: null });
    },
    "attention.ackSession": (intent) => handleAttentionAck(ctx, intent),
  };
}
