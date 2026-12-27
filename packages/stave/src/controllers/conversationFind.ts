import {
  ClefOp,
  SessionSearchRequestSchema,
  SessionSearchResponseSchema,
  type SessionSearchResponse,
} from "@solir/protocol";
import { ClefRpcError } from "../clef/errors";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import {
  emptyFind,
  type ConversationFind,
  type ConversationMatch,
} from "../state/conversationFind";
import type { ControllerContext } from "./types";

type Find = ParsedIntentByKind<"conversation.find">;
const limit = 1000;

function setFind(ctx: ControllerContext, id: string, next?: ConversationFind) {
  ctx.store.setState((state) => {
    const findBySession = { ...state.findBySession };
    if (next) findBySession[id] = next;
    else delete findBySession[id];
    return { findBySession };
  });
}

function editFind(prev: ConversationFind, intent: Find): ConversationFind {
  const query = intent.query ?? prev.query;
  const next = {
    ...emptyFind,
    focus: prev.focus,
    query,
    caseSensitive: intent.caseSensitive ?? prev.caseSensitive,
    wholeWord: intent.wholeWord ?? prev.wholeWord,
    regex: intent.regex ?? prev.regex,
    anchor: intent.blockId,
  };
  if (!query) return next;
  return { ...next, status: "pending" };
}

function indexOf(hits: readonly ConversationMatch[], anchor?: string) {
  if (anchor) {
    const i = hits.findIndex((row) => row.blockId === anchor);
    if (i >= 0) return i;
  }
  return Math.max(0, hits.length - 1);
}

function showHit(ctx: ControllerContext, sid: string, query: ConversationFind, intent: Find) {
  if (!intent.blockId) return;
  const target = {
    blockId: intent.blockId,
    eventSeq: intent.eventSeq ?? 0,
    epoch: intent.epoch ?? 0,
    snippet: "",
    offset: 0,
    length: 0,
  };
  if (!intent.query) return setFind(ctx, sid, { ...emptyFind, jumpOnly: true, hits: [target] });
  setFind(ctx, sid, { ...editFind({ ...emptyFind, focus: query.focus }, intent), hits: [target] });
}

function requestPage(
  ctx: ControllerContext,
  sid: string,
  q: ConversationFind,
  cursor: { before: bigint; epoch: bigint; room: number }
) {
  return ctx.clef.call({
    op: ClefOp.SESSION_SEARCH,
    reqSchema: SessionSearchRequestSchema,
    resSchema: SessionSearchResponseSchema,
    reqInit: {
      sessionId: sid,
      query: q.query,
      caseSensitive: q.caseSensitive,
      wholeWord: q.wholeWord,
      regex: q.regex,
      limit: cursor.room,
      beforeSeq: cursor.before,
      expectedEpoch: cursor.epoch,
    },
  });
}

function readHits(result: SessionSearchResponse, sid: string): ConversationMatch[] {
  return result.hits.map((row) => {
    if (row.sessionId !== sid || !row.blockId || row.epoch !== result.epoch)
      throw new Error("Mismatched conversation search");
    return {
      blockId: row.blockId,
      eventSeq: Number(row.eventSeq),
      epoch: Number(row.epoch),
      snippet: row.snippet,
      offset: row.offset,
      length: row.length,
    };
  });
}

function finishSearch(
  q: ConversationFind,
  rows: ConversationMatch[],
  truncated: boolean
): ConversationFind {
  const hits = rows.toReversed();
  if (q.anchor && !hits.length && q.hits[0]) hits.push(q.hits[0]);
  return { ...q, status: "ready", hits, index: indexOf(hits, q.anchor), truncated };
}

function nextCursor(page: SessionSearchResponse, epoch: bigint, before: bigint) {
  if (epoch && page.epoch !== epoch) return false;
  if (before && page.nextBeforeSeq >= before) return false;
  return page.nextBeforeSeq >= 0n;
}

async function findMatches(ctx: ControllerContext, sid: string, q: ConversationFind) {
  const request: ConversationFind = { ...q, status: "loading" };
  setFind(ctx, sid, request);
  const current = () => ctx.store.getState().findBySession[sid] === request;
  try {
    await loadMatches(ctx, sid, q, current);
  } catch (error) {
    if (current()) setFind(ctx, sid, { ...q, status: findError(error) });
  }
}

async function loadMatches(
  ctx: ControllerContext,
  sid: string,
  q: ConversationFind,
  current: () => boolean
) {
  const hits: ConversationMatch[] = [];
  let before = 0n;
  let epoch = BigInt(ctx.store.getState().sessions.find((x) => x.id === sid)?.epoch ?? 0);
  while (current()) {
    const page = await requestPage(ctx, sid, q, { before, epoch, room: limit - hits.length });
    if (!current()) return;
    if (!nextCursor(page, epoch, before)) return setFind(ctx, sid, { ...q, status: "stale" });
    hits.push(...readHits(page, sid));
    epoch = page.epoch;
    before = page.nextBeforeSeq;
    if (!before || hits.length >= limit)
      return setFind(ctx, sid, finishSearch(q, hits, page.truncated || before > 0n));
  }
}
function findError(error: unknown): ConversationFind["status"] {
  if (error instanceof ClefRpcError && error.reason === "HISTORY_CHANGED") return "stale";
  if (error instanceof Error && /invalid regular expression/i.test(error.message)) return "invalid";
  return "failed";
}

export function conversationFind(ctx: ControllerContext, intent: Find) {
  const state = ctx.store.getState();
  const sid = intent.sessionId ?? state.activeSessionId;
  if (!sid || !state.sessions.some((s) => s.id === sid)) return;
  const prev = state.findBySession[sid] ?? emptyFind;
  if (intent.action === "open") return setFind(ctx, sid, openFind(prev));
  if (intent.action === "close") return setFind(ctx, sid);
  return applyAction(ctx, sid, prev, intent);
}

function openFind(prev: ConversationFind): ConversationFind {
  let status = prev.status;
  if (status === "loading") status = "pending";
  if (prev.jumpOnly) return { ...emptyFind, focus: prev.focus + 1 };
  return { ...prev, status, focus: prev.focus + 1 };
}

function move(prev: ConversationFind, step = 1) {
  if (!prev.hits.length || prev.status !== "ready") return prev;
  return { ...prev, index: (prev.index + step + prev.hits.length) % prev.hits.length };
}

function applyAction(ctx: ControllerContext, sid: string, prev: ConversationFind, intent: Find) {
  switch (intent.action) {
    case "jump":
      return showHit(ctx, sid, prev, intent);
    case "query":
      return setFind(ctx, sid, editFind(prev, intent));
    case "search":
      if (prev.status !== "pending" || !prev.query) return;
      return findMatches(ctx, sid, prev);
    case "stale":
      return markStale(ctx, sid, prev, intent.blockId);
    case "move":
      return setFind(ctx, sid, move(prev, intent.step));
  }
}

function markStale(ctx: ControllerContext, sid: string, prev: ConversationFind, blockId?: string) {
  if (blockId && prev.hits[prev.index]?.blockId !== blockId) return;
  if (!prev.jumpOnly) return setFind(ctx, sid, { ...prev, hits: [], status: "stale" });
  setFind(ctx, sid);
  ctx.showToast(ctx.i18n.t("web:transcript.messageMissing"));
}
