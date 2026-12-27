import { describe, it, expect, vi } from "vite-plus/test";
import type { SessionSummary } from "@solir/protocol";
import { createStaveStore } from "./state/store";
import { parseIntentAtBoundary } from "./intents/parse";
import { parseExternalAppIntent } from "./index";
import {
  saveReviewNote,
  deliverReviewBatch,
  acknowledgeNotes,
  type ReviewBatch,
} from "./controllers/reviewNotes";
import { formatReviewNotesPrompt } from "./controllers/orchestrationReviewHelpers";

function session(id: string): SessionSummary {
  return {
    id,
    projectId: "project",
    title: id,
    cli: "codex",
    permissionMode: "standard",
    epoch: 1,
    lastSeq: 0,
    eventCount: 0,
    pendingApproval: false,
    updatedAt: "",
  };
}
const anchor = {
  filePath: "app.ts",
  lineStart: 3,
  lineNumber: 4,
  side: "old",
  lineText: "-old()\n-removed()",
} as const;
function workspace() {
  const store = createStaveStore({
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  });
  const projectId = "project";
  store.setState({
    sessions: [session("first"), session("second")],
    activeProjectId: projectId,
    activeSessionId: "first",
  });
  const notes = () => store.getState().reviewNotesByProjectId[projectId] ?? [];
  function save(comment: string, noteId?: string) {
    const parsed = parseIntentAtBoundary({
      kind: "review.addDiffNote",
      projectId,
      ...anchor,
      comment,
      noteId,
    });
    if (!parsed.ok || parsed.intent.kind !== "review.addDiffNote")
      throw new Error("Invalid fixture");
    saveReviewNote(store, parsed.intent);
  }
  function batch(sessionId = "first"): ReviewBatch {
    const parsed = parseIntentAtBoundary({ kind: "review.deliverNotes", projectId, sessionId });
    if (!parsed.ok || parsed.intent.kind !== "review.deliverNotes")
      throw new Error("Invalid fixture");
    return {
      intent: parsed.intent,
      viewKey: store.getState().sessionViewKey,
      idempotencyKey: crypto.randomUUID(),
      notes: notes(),
      formattedPrompt: formatReviewNotesPrompt(notes()),
    };
  }
  return { store, save, notes, batch };
}

describe("Review comments", () => {
  it("parses ranges without crossing a gap or accepting invalid sides or forged fields", () => {
    const payload = { kind: "review.compose", target: anchor, comment: "" };
    expect(parseExternalAppIntent(payload)).toMatchObject(payload);
    for (const invalid of [
      { lineStart: 5 },
      { lineStart: 0 },
      { lineNumber: 1003 },
      { lineNumber: null },
      { lineNumber: Infinity },
      { side: "both" },
      { lineStart: 1.2 },
      { noteId: " " },
      { lineText: null },
    ]) {
      expect(() =>
        parseExternalAppIntent({ ...payload, target: { ...anchor, ...invalid } })
      ).toThrow();
    }
    expect(parseExternalAppIntent({ ...payload, target: null })).toEqual({
      ...payload,
      target: null,
    });
    const item = {
      kind: "review.addDiffNote",
      projectId: "project",
      ...anchor,
      comment: "Review",
      noteId: "id",
    };
    expect(parseExternalAppIntent(item)).toMatchObject(item);
    expect(() => parseExternalAppIntent({ ...item, side: "both" })).toThrow();
  });
  it("keeps only later edits and new comments when the first session finishes in the background", async () => {
    const { store, notes, save, batch } = workspace();
    save("First");
    save("Second");
    const sent = batch();
    expect(sent.formattedPrompt).toContain("app.ts:3-4 (original)");
    expect(sent.formattedPrompt).toContain("-removed()");
    let release!: () => void;
    const pause = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = vi.fn(async () => {
      await pause;
      acknowledgeNotes(store, sent);
    });
    const pending = deliverReviewBatch(store, sent, send);
    await deliverReviewBatch(store, batch(), send);
    expect(send).toHaveBeenCalledOnce();
    expect(store.getState().reviewDelivery).toBe(sent.idempotencyKey);
    save("Amended", sent.notes[1]!.id);
    save("New");
    store.setState({ reviewDraft: { target: anchor, comment: "Draft" } });
    store.setState({ activeSessionId: "second" });
    expect(notes()).toEqual([]);
    expect(store.getState().reviewDraft).toBeUndefined();
    expect(store.getState().reviewDelivery).toBeUndefined();
    save("Separate");
    release();
    await pending;
    expect(notes().map((note) => note.comment)).toEqual(["Separate"]);
    store.setState({ activeSessionId: "first" });
    expect(store.getState().reviewDraft?.comment).toBe("Draft");
    expect(store.getState().reviewDelivery).toBeUndefined();
    expect(notes().map((note) => note.comment)).toEqual(["Amended", "New"]);
    expect(notes()[0]?.id).toBe(sent.notes[1]!.id);
  });
  it("fails closed on stale delivery and keeps the same selected code through a retry", async () => {
    const { store, save, batch, notes } = workspace();
    save("One");
    const fail = vi.fn(async () => {
      throw new Error("Offline");
    });
    await deliverReviewBatch(store, batch("second"), fail);
    expect(fail).not.toHaveBeenCalled();
    const attempted = batch();
    await expect(deliverReviewBatch(store, attempted, fail)).rejects.toThrow("Offline");
    expect(store.getState().reviewDelivery).toBeUndefined();
    expect(notes()).toEqual(attempted.notes);
    const retried = batch();
    await deliverReviewBatch(store, retried, async () => {
      acknowledgeNotes(store, attempted);
      expect(notes()).toEqual(attempted.notes);
      acknowledgeNotes(store, retried);
    });
    expect(notes()).toEqual([]);
  });
});
