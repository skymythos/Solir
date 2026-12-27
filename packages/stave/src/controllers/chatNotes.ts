import {
  ClefOp,
  SessionNotesRequestSchema,
  SessionNotesSchema,
  type SessionSummary,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { resolvedTargetEnv } from "../state/connectorSelectors";
import type { StaveState } from "../state/types";
import { supportsChatMemory } from "../state/conversationSelectors";
import { type ChatNotePanel, type ChatNotes, type NotesView } from "../state/chatNotes";
import { updateSessionView } from "../state/sessionView";
import { resolveComposerSession } from "./connectorSendHelper";
import type { ControllerContext } from "./types";

type Command = ParsedIntentByKind<"session.notes">;
const empty: ChatNotes = {
  sessionId: "",
  version: "",
  use: false,
  generate: false,
  configured: false,
  inheritUse: true,
  epoch: 0,
  summaryAvailable: false,
  started: false,
  feedback: new Map(),
};

function memoryPanel(state: StaveState): ChatNotePanel | undefined {
  if (supportsChatMemory(state)) return { kind: "memory" };
  return undefined;
}
function notePanel(state: StaveState, command: Command): ChatNotePanel | undefined {
  if (command.action === "memory") return memoryPanel(state);
  if (command.action !== "feedback" || !command.rating) return;
  const answer = state.blocksById[command.blockId ?? ""];
  if (
    answer?.role !== "assistant" ||
    answer.sessionId !== state.activeSessionId ||
    !answer.meta?.eventSeq
  )
    return;
  return {
    kind: "feedback",
    blockId: answer.id,
    rating: command.rating,
    eventSeq: answer.meta.eventSeq,
  };
}

function invoke(
  ctx: ControllerContext,
  session: SessionSummary,
  action: string,
  values?: {
    expectedVersion: string;
    useMemories?: boolean;
    generateMemories?: boolean;
    blockId?: string;
    eventSeq?: bigint;
    rating?: string;
    detail?: string;
  }
) {
  return ctx.clef.call({
    op: ClefOp.SESSION_NOTES,
    reqSchema: SessionNotesRequestSchema,
    resSchema: SessionNotesSchema,
    reqInit: { sessionId: session.id, expectedEpoch: BigInt(session.epoch), action, ...values },
  });
}

type Result = Awaited<ReturnType<typeof invoke>>;
function notes(session: SessionSummary, value: Result): ChatNotes {
  if (value.sessionId !== session.id || !value.version)
    throw new Error("Missing conversation notes");
  return {
    sessionId: value.sessionId,
    version: value.version,
    configured: value.configured,
    inheritUse: value.inheritUse || !value.configured,
    epoch: session.epoch,
    summaryAvailable: value.summaryAvailable,
    started: value.started,
    use: value.useMemories,
    generate: value.generateMemories,
    feedback: new Map(
      value.feedback.map((item) => [item.blockId, { rating: item.rating, detail: item.detail }])
    ),
  };
}

function update(ctx: ControllerContext, key: string, pending: NotesView, next: NotesView) {
  updateSessionView(ctx.store, key, (view) => {
    if (view.notes !== pending) return;
    return { notes: next };
  });
}

function needsRead(previous: NotesView | undefined, session: SessionSummary | undefined) {
  return !!session && !previous?.data && !previous?.pending;
}
async function read(
  ctx: ControllerContext,
  state: StaveState,
  session: SessionSummary | undefined,
  command: Command
) {
  const { sessionViewKey: key, notes: previous } = state;
  const panel = notePanel(state, command) ?? previous?.panel;
  if (!panel && command.action !== "inspect") return;
  if (command.action === "inspect" && !needsRead(previous, session)) return;
  if (!session) return ctx.store.setState({ notes: { panel, data: empty } });
  const pending: NotesView = { panel, pending: "read", data: previous?.data };
  ctx.store.setState({ notes: pending });
  try {
    const data = notes(session, await invoke(ctx, session, "read"));
    update(ctx, key, pending, { panel, data });
  } catch {
    update(ctx, key, pending, { panel, error: true, data: pending.data });
  }
}

function issue(
  ctx: ControllerContext,
  session: SessionSummary,
  { data, panel }: { data: ChatNotes; panel: ChatNotePanel },
  command: Command
) {
  const expectedVersion = data.version;
  if (panel.kind === "feedback") {
    let rating: string = panel.rating;
    if (command.action === "remove") rating = "";
    return invoke(ctx, session, "rate", {
      expectedVersion,
      blockId: panel.blockId,
      eventSeq: BigInt(panel.eventSeq),
      rating,
      detail: command.detail,
    });
  }
  if (command.action === "summary") return invoke(ctx, session, "summary", { expectedVersion });
  return invoke(ctx, session, "memory", {
    expectedVersion,
    useMemories: command.use,
    generateMemories: command.generate,
  });
}

function savedText(
  ctx: ControllerContext,
  panel: ChatNotePanel,
  command: Command,
  deferred: boolean
) {
  if (panel.kind === "memory") {
    if (deferred) return ctx.i18n.t("web:chatNotes.deferred");
    return ctx.i18n.t("web:chatNotes.applied");
  }
  if (command.action === "remove") return ctx.i18n.t("web:chatNotes.removed");
  return ctx.i18n.t("web:chatNotes.thanks");
}

function canSave(view?: NotesView) {
  return view && !view.pending && !view.error;
}
async function save(ctx: ControllerContext, state: StaveState, command: Command) {
  const { panel, data } = state.notes ?? {};
  if (!panel || !data || !canSave(state.notes)) return;
  let key = state.sessionViewKey;
  const summary = command.action === "summary";
  let phase: NotesView["pending"] = "save";
  if (summary) phase = "summary";
  const pending: NotesView = { panel, data, pending: phase };
  ctx.store.setState({ notes: pending });
  try {
    let id = data.sessionId;
    if (!id) {
      const bound = await resolveComposerSession(ctx, key, "");
      id = bound.sessionId;
      key = bound.key;
    }
    const session = localSession(ctx, id);
    const source = await loaded(ctx, data, session);
    const result = await issue(ctx, session, { data: source, panel }, command);
    const value = notes(session, result);
    if (summary) return update(ctx, key, pending, { data: value, panel, summary: result.summary });
    update(ctx, key, pending, { data: value });
    ctx.showToast(savedText(ctx, panel, command, result.deferred));
  } catch {
    update(ctx, key, pending, { panel, data, error: true });
  }
}
async function loaded(ctx: ControllerContext, data: ChatNotes, session: SessionSummary) {
  if (data.sessionId && data.epoch !== session.epoch) throw new Error("Conversation changed");
  if (data.version) return data;
  return notes(session, await invoke(ctx, session, "read"));
}

export function controlNotes(ctx: ControllerContext, command: Command) {
  const state = ctx.store.getState();
  const session = state.sessions.find((s) => s.id === state.activeSessionId);
  if (state.notes?.pending === "save") return;
  if (command.action === "cancel")
    return ctx.store.setState({ notes: { data: state.notes?.data } });
  if (!allowed(state, session)) return;
  if (["save", "remove", "summary"].includes(command.action)) return save(ctx, state, command);
  return read(ctx, state, session, command);
}

function localSession(ctx: ControllerContext, id: string) {
  const session = ctx.store.getState().sessions.find((s) => s.id === id);
  if (!session || session.sshHostId || session.executionEnv === "remote")
    throw new Error("No local conversation");
  return session;
}
function allowed(state: StaveState, session: SessionSummary | undefined) {
  return (
    resolvedTargetEnv(state) === "local" &&
    !session?.archived &&
    !session?.sshHostId &&
    session?.executionEnv !== "remote"
  );
}
