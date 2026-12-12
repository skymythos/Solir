import {
  ClefOp,
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  StopSessionRequestSchema,
  TurnEventSchema,
  type StreamBlock,
} from "@solir/protocol";
import {
  assertInv08StateSafety,
  persistSessionBookmarks,
  toggleSessionBookmark,
} from "../state/store";
import type { ComposerQuote } from "../state/types";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { updateSessionStreaming } from "./syncController";
import { runWithErrorToast, showErrorToast, type ControllerContext } from "./types";

type ChatHandlers = Pick<
  ParsedIntentRegistry,
  "chat.send" | "chat.stop" | "sidechat.send" | "block.toggleCollapse" | "block.toggleBookmark"
>;

function formatPromptWithQuote(prompt: string, quote: ComposerQuote | null): string {
  if (!quote) return prompt;
  const quotedLines = quote.text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  return `${quotedLines}\n\n${prompt}`;
}

function buildSendReqInit(
  prev: ReturnType<ControllerContext["store"]["getState"]>,
  intent: ParsedIntentByKind<"chat.send">,
  effectivePrompt: string
) {
  const targetSession = prev.sessions.find((s) => s.id === intent.sessionId);
  return {
    sessionId: intent.sessionId,
    prompt: effectivePrompt,
    toolId: intent.cli,
    model: intent.model ?? prev.selectedModel,
    effort: intent.effort ?? prev.selectedEffort,
    attachments: [...(intent.attachments ?? prev.composerAttachments)],
    mountedSkills: [...(intent.mountedSkills ?? prev.composerMountedSkills)],
    mountedMcps: [...(intent.mountedMcps ?? prev.composerMountedMcps)],
    projectId: targetSession?.projectId ?? prev.activeProjectId ?? "",
    idempotencyKey: intent.idempotencyKey,
  };
}

function buildUserBlockMeta(attachments: readonly string[]): StreamBlock["meta"] {
  if (attachments.length === 0) return undefined;
  return { attachments: [...attachments] };
}

async function handleChatSend(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"chat.send">
): Promise<void> {
  const prev = ctx.store.getState();
  if (prev.processedIdempotencyKeys[intent.idempotencyKey]) return;

  const sentAttachments = intent.attachments ?? prev.composerAttachments;
  const effectivePrompt = formatPromptWithQuote(intent.prompt, prev.composerQuote);
  const userBlock: StreamBlock = {
    id: `blk-user-${intent.idempotencyKey}`,
    sessionId: intent.sessionId,
    role: "user",
    kind: "text",
    content: effectivePrompt,
    cli: intent.cli,
    meta: buildUserBlockMeta(sentAttachments),
    createdAt: new Date().toISOString(),
  };
  assertInv08StateSafety(userBlock);

  const reqInit = buildSendReqInit(prev, intent, effectivePrompt);
  const currentIds = prev.blockIdsBySession[intent.sessionId] ?? [];
  ctx.store.setState({
    ...updateSessionStreaming(prev, intent.sessionId, true),
    composerAttachments: [],
    composerQuote: null,
    cliLockedBySession: { ...prev.cliLockedBySession, [intent.sessionId]: true },
    processedIdempotencyKeys: { ...prev.processedIdempotencyKeys, [intent.idempotencyKey]: true },
    blocksById: { ...prev.blocksById, [userBlock.id]: userBlock },
    blockIdsBySession: {
      ...prev.blockIdsBySession,
      [intent.sessionId]: [...currentIds, userBlock.id],
    },
  });

  try {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_SEND,
      reqSchema: SendPromptRequestSchema,
      reqInit,
      resSchema: SendPromptResponseSchema,
      idempotencyKey: intent.idempotencyKey,
    });
    const latest = ctx.store.getState();
    ctx.store.setState({
      lastSeqBySession: {
        ...latest.lastSeqBySession,
        [intent.sessionId]: Math.max(
          latest.lastSeqBySession[intent.sessionId] ?? 0,
          Number(res.userEventSeq)
        ),
      },
    });
  } catch (err) {
    const latest = ctx.store.getState();
    ctx.store.setState(updateSessionStreaming(latest, intent.sessionId, false));
    showErrorToast(ctx, err, "Failed to dispatch prompt");
  }
}

async function handleSideChatSend(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"sidechat.send">
): Promise<void> {
  const userBlock: StreamBlock = {
    id: `side-u-${intent.idempotencyKey}`,
    sessionId: "side-chat",
    role: "user",
    kind: "text",
    content: intent.prompt,
    createdAt: new Date().toISOString(),
  };
  assertInv08StateSafety(userBlock);
  ctx.store.setState((s) => ({ sideChatBlocks: [...s.sideChatBlocks, userBlock] }));
  await runWithErrorToast(ctx, "Failed to dispatch side-chat prompt", async () => {
    await ctx.clef.call({
      op: ClefOp.SESSION_SEND,
      reqSchema: SendPromptRequestSchema,
      reqInit: {
        sessionId: "side-chat",
        prompt: intent.prompt,
        toolId: ctx.store.getState().selectedCli,
        idempotencyKey: intent.idempotencyKey,
      },
      resSchema: SendPromptResponseSchema,
      idempotencyKey: intent.idempotencyKey,
    });
  });
}

export function createChatHandlers(ctx: ControllerContext): ChatHandlers {
  return {
    "chat.send": (intent) => handleChatSend(ctx, intent),
    "chat.stop": () =>
      runWithErrorToast(ctx, "Failed to stop session", async () => {
        const sessionId = ctx.store.getState().activeSessionId;
        await ctx.clef.call({
          op: ClefOp.SESSION_STOP,
          reqSchema: StopSessionRequestSchema,
          reqInit: { sessionId },
          resSchema: TurnEventSchema,
        });
        ctx.store.setState(updateSessionStreaming(ctx.store.getState(), sessionId, false));
      }),
    "sidechat.send": (intent) => handleSideChatSend(ctx, intent),
    "block.toggleCollapse": (intent) => {
      const prev = ctx.store.getState();
      const target = prev.blocksById[intent.blockId];
      if (!target) return;
      ctx.store.setState({
        blocksById: {
          ...prev.blocksById,
          [intent.blockId]: { ...target, collapsed: !target.collapsed },
        },
      });
    },
    "block.toggleBookmark": (intent) => {
      const prev = ctx.store.getState().bookmarkedBlockIdsBySession;
      const next = toggleSessionBookmark(prev, intent.sessionId, intent.blockId);
      persistSessionBookmarks(ctx.native.storage, next);
      ctx.store.setState({ bookmarkedBlockIdsBySession: next });
    },
  };
}
