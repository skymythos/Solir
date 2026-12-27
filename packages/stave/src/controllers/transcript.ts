import {
  ClefOp,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  type SessionSummary,
  type LoadSessionBlocksResponse,
} from "@solir/protocol";
import { mapStreamBlock } from "../clef/mappers";
import { transcriptPart, transcriptTitle } from "./transcriptMarkdown";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import type { ControllerContext } from "./types";

const transcriptPageSize = 64;
const visibleHistorySize = 50;

type Command = ParsedIntentByKind<"conversation.export">;
const maxBytes = 8 << 20;
const codec = new TextEncoder();
class Incomplete extends Error {}
class TooLarge extends Error {}

function verifyPage(session: SessionSummary, page: LoadSessionBlocksResponse, before: bigint) {
  if (
    page.sessionId !== session.id ||
    page.revision !== session.revision ||
    page.epoch !== BigInt(session.epoch)
  )
    throw new Incomplete();
  if (page.hasMore && (page.nextBeforeSeq <= 0n || (before > 0n && page.nextBeforeSeq >= before)))
    throw new Incomplete();
  if (page.latestSeq !== BigInt(session.lastSeq)) throw new Incomplete();
}

class Transcript {
  private readonly parts: string[][] = [];
  private size = 0;
  constructor(
    private readonly session: SessionSummary,
    private readonly current: () => boolean
  ) {}
  private append(part: string, buffer: string[]) {
    this.size += codec.encode(part).byteLength + 2;
    if (this.size > maxBytes) throw new TooLarge();
    buffer.push(part);
  }
  private async page(ctx: ControllerContext, beforeSeq: bigint) {
    const { id: sessionId, epoch } = this.session;
    const result = await ctx.clef.call({
      op: ClefOp.SESSION_LOAD_BLOCKS,
      reqSchema: LoadSessionBlocksRequestSchema,
      resSchema: LoadSessionBlocksResponseSchema,
      reqInit: { sessionId, beforeSeq, expectedEpoch: BigInt(epoch), limit: transcriptPageSize },
    });
    verifyPage(this.session, result, beforeSeq);
    const sections: string[] = [];
    for (const item of result.blocks) {
      if (item.sessionId !== sessionId || !this.current()) throw new Incomplete();
      this.append(await transcriptPart(ctx, mapStreamBlock(item)), sections);
    }
    this.parts.push(sections);
    if (result.hasMore) return result.nextBeforeSeq;
    return 0n;
  }
  async build(ctx: ControllerContext) {
    let cursor = 0n;
    do {
      if (!this.current()) throw new Incomplete();
      cursor = await this.page(ctx, cursor);
    } while (cursor > 0n);
    const title: string[] = [];
    this.append(transcriptTitle(this.session.title), title);
    return [...title, ...this.parts.toReversed().flat()].join("\n\n") + "\n";
  }
}

function fileName(title: string) {
  const stem = Array.from(
    title
      .replace(/[^\p{Letter}\p{Number} _.-]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim()
  )
    .slice(0, visibleHistorySize)
    .join("")
    .replace(/^[. ]+|[. ]+$/gu, "");
  return (stem || "Conversation") + ".md";
}
async function deliver(
  ctx: ControllerContext,
  action: Command["action"],
  session: SessionSummary,
  body: string
) {
  if (action === "copy") {
    await ctx.native.hostUI.copyToClipboard(body);
    return ctx.i18n.t("web:transcript.copied");
  }
  const save = ctx.native.desktop.file?.saveCopy;
  if (!save) throw new Error("Save unavailable");
  const name = fileName(session.title);
  if (await save(name, codec.encode(body))) return ctx.i18n.t("web:tree.saved", { name });
  return "";
}
function exportError(ctx: ControllerContext, error: unknown) {
  if (error instanceof TooLarge) return ctx.i18n.t("web:transcript.large");
  if (error instanceof Incomplete) return ctx.i18n.t("web:transcript.changed");
  return ctx.i18n.t("web:transcript.failed");
}
export async function exportTranscript(ctx: ControllerContext, intent: Command) {
  const state = ctx.store.getState();
  const session = state.sessions.find((s) => s.id === intent.sessionId);
  if (intent.action === "cancel") return cancelExport(ctx, intent.sessionId);
  if (!session?.revision || state.transcript || state.streamingBySession[session.id]) return;
  if (session.sshHostId || session.executionEnv === "remote") return;
  return runExport(ctx, session, intent);
}
async function runExport(ctx: ControllerContext, session: SessionSummary, intent: Command) {
  const token = crypto.randomUUID();
  const owned = () => ctx.store.getState().transcript?.token === token;
  ctx.store.setState({ transcript: { id: session.id, token } });
  try {
    const current = () =>
      owned() &&
      ctx.store.getState().sessions.find((s) => s.id === session.id)?.revision === session.revision;
    const output = await new Transcript(session, current).build(ctx);
    if (!owned()) return;
    if (!current()) throw new Incomplete();
    ctx.store.setState({ transcript: { id: session.id, token, delivering: true } });
    const text = await deliver(ctx, intent.action, session, output);
    if (text) ctx.showToast(text);
  } catch (error) {
    if (owned()) ctx.showToast(exportError(ctx, error));
  } finally {
    if (owned()) ctx.store.setState({ transcript: undefined });
  }
}
function cancelExport(ctx: ControllerContext, id: string) {
  const task = ctx.store.getState().transcript;
  if (task?.id === id && !task.delivering) ctx.store.setState({ transcript: undefined });
}
