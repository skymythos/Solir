import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  ClefOp,
  CodeNavigationRequestSchema,
  CodeNavigationResponseSchema,
  ListFilesRequestSchema,
  ListFilesResponseSchema,
  SessionReceiptRequestSchema,
  SendPromptResponseSchema,
  create,
  toBinary,
} from "@solir/protocol";
import { setup, sessionId } from "./testSupport/continuity";
import { StaveScheduler, onExpiry } from "./scheduler";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const payload = (runId: string) =>
  toBinary(SendPromptResponseSchema, create(SendPromptResponseSchema, { runId }));

describe("Clef call deadlines", () => {
  it("expires a receipt without accepting its late response for a newer call", async ({
    onTestFinished,
  }) => {
    const { graph, paused, requests, reply } = await setup();
    onTestFinished(() => graph.dispose());
    const op = ClefOp.SESSION_RECEIPT;
    paused.add(op);
    const receipt = (requestKey: string) =>
      graph.clef.call({
        op,
        reqSchema: SessionReceiptRequestSchema,
        reqInit: { sessionId, requestKey },
        resSchema: SendPromptResponseSchema,
      });
    const first = receipt("old");
    const expired = expect(first).rejects.toThrow("No confirmation");
    await vi.advanceTimersByTimeAsync(10_000);
    await expired;
    const second = receipt("new");
    const [old, current] = requests(op);
    if (!old || !current) throw new Error("Expected two pending receipts");
    reply(old.reqId, payload("stale"));
    reply(current.reqId, payload("current"));
    await expect(second).resolves.toMatchObject({ runId: "current" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds content search without timing out a normal directory listing", async ({
    onTestFinished,
  }) => {
    const { graph, paused, requests, reply } = await setup();
    onTestFinished(() => graph.dispose());
    const op = ClefOp.PROJECT_LIST_FILES;
    paused.add(op);
    const list = (contentQuery?: { query: string }) =>
      graph.clef.call({
        op,
        reqSchema: ListFilesRequestSchema,
        reqInit: { sessionId, contentQuery },
        resSchema: ListFilesResponseSchema,
      });
    const directory = list();
    const sent = requests(op);
    const listing = sent.at(-1);
    if (!listing) throw new Error("Missing directory request");
    expect(vi.getTimerCount()).toBe(0);
    const expired = expect(list({ query: "term" })).rejects.toThrow("No confirmation");
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(7000);
    await expired;
    await vi.advanceTimersByTimeAsync(60_000);
    reply(listing.reqId, new Uint8Array());
    await expect(directory).resolves.toBeDefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["cancel", "main.swift", 3000],
    ["definition", "main.go", 20_000],
    ["definition", "Main.SWIFT", 40_000],
  ] as const)("keeps the %s budget for %s", async (action, path, budget) => {
    const { graph, paused } = await setup();
    try {
      paused.add(ClefOp.CODE_NAVIGATION);
      const result = graph.clef.call({
        op: ClefOp.CODE_NAVIGATION,
        reqSchema: CodeNavigationRequestSchema,
        reqInit: { action, path },
        resSchema: CodeNavigationResponseSchema,
      });
      const expired = expect(result).rejects.toThrow("No confirmation");
      await vi.advanceTimersByTimeAsync(budget - 1);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expired;
    } finally {
      graph.dispose();
    }
  });

  it("disposes a pending call and clears the deadline before the next turn", async () => {
    const { graph, paused } = await setup();
    const op = ClefOp.SESSION_RECEIPT;
    paused.add(op);
    const request = graph.clef.call({
      op,
      reqSchema: SessionReceiptRequestSchema,
      reqInit: { sessionId, requestKey: "probe" },
      resSchema: SendPromptResponseSchema,
    });
    graph.dispose();
    await expect(request).rejects.toThrow("disposed");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Stave scheduling", () => {
  it("cancels queued UI work, clock notifications and pending expiry on disposal", () => {
    const scheduler = new StaveScheduler();
    const tick = vi.fn();
    scheduler.schedule("toastDismissal", tick);
    scheduler.watchClock("second", tick);
    scheduler.onExpiry(Date.now() + 4000, tick);
    vi.advanceTimersByTime(1000);
    expect(tick).toHaveBeenCalledTimes(1);
    scheduler.disposeAll();
    vi.advanceTimersByTime(60_000);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("expires a task notice relative to the completion receipt, including after remount", () => {
    const scheduler = new StaveScheduler();
    const completedAt = Date.now();
    const notify = vi.fn();
    vi.advanceTimersByTime(2000);
    const deadline = scheduler.completionNoticeUntil(completedAt);
    scheduler.onExpiry(deadline, notify);
    vi.advanceTimersByTime(399);
    expect(notify).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(notify).toHaveBeenCalledOnce();
    scheduler.disposeAll();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rearms long expiry and never fires early at the platform timer limit", () => {
    const fn = vi.fn();
    const limit = 2_147_483_647;
    const timer = onExpiry(Date.now() + limit + 2, fn);
    vi.advanceTimersByTime(limit + 1);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledOnce();
    timer.cancel();
    expect(vi.getTimerCount()).toBe(0);
  });
});
