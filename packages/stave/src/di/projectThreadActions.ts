import type { SessionSummary, SubagentActivityItem } from "@solir/protocol";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import {
  projectThreads,
  currentAssignment,
  compatibleAssignments,
  readyToStart,
  threadChoice,
  threadResult,
  threadNoteLimit,
} from "../state/projectThreads";
import { localProjectMain, projectChild } from "../types/threadPanel";
import { modelAvailable, revisionSelection } from "../types/runtimeModels";
import { isSessionCliLocked } from "../state/cliSelection";
import { editDraft, updateSessionView } from "../state/sessionView";
import type { StaveState } from "../state/types";
import { parseNonEmptyTrimmed } from "../types/values";
import { sendWithReceipt } from "../controllers/sendReceipt";
import { runWithErrorToast, type ControllerContext } from "../controllers/types";

type ProjectThreadHandlers = Pick<
  ParsedIntentRegistry,
  "project.threads" | "project.threadOptions" | "project.startThreads" | "project.returnThread"
>;

function activeMain(state: StaveState, viewKey: string) {
  if (state.sessionViewKey !== viewKey || state.activeTab !== "chat") return;
  return localProjectMain(state);
}

function setPane(ctx: ControllerContext, intent: ParsedIntentByKind<"project.threads">) {
  const state = ctx.store.getState();
  if (!activeMain(state, intent.viewKey)) return;
  if (intent.id && !projectThreads(state).some((row) => row.id === intent.id)) return;
  ctx.store.setState({
    summaryOpen: true,
    projectThreads: { ...state.projectThreads, pane: intent.pane, selectedId: intent.id ?? "" },
  });
}

function changeOptions(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.threadOptions">
) {
  const state = ctx.store.getState();
  if (!activeMain(state, intent.viewKey) || isSessionCliLocked(state)) return;
  const view = state.projectThreads;
  const selection = { model: intent.model, effort: intent.effort };
  if (!intent.id) {
    let defaults;
    if (selection.model) defaults = { ...selection, toolId: state.selectedCli };
    ctx.store.setState({ projectThreads: { ...view, defaults } });
    return;
  }
  const row = projectThreads(state).find((r) => r.id === intent.id);
  if (row?.status !== "pending" || !row.suggestion) return;
  const note = intent.note ?? threadChoice(view, row.suggestion).note;
  const choices = { ...view.choices, [row.id]: { ...selection, note } };
  ctx.store.setState({ projectThreads: { ...view, choices } });
}

function stageResult(ctx: ControllerContext, intent: ParsedIntentByKind<"project.returnThread">) {
  const state = ctx.store.getState();
  const view = state.projectThreads;
  if (!activeMain(state, intent.viewKey) || !state.summaryOpen || isSessionCliLocked(state)) return;
  const row = currentAssignment(projectThreads(state), view.selectedId);
  if (!row || row.id !== intent.id) return;
  const answer = threadResult(state, row);
  if (!answer) return;
  const source = ctx.i18n.t("web:threads.returnSource", { title: row.title });
  const text = [source, answer].join("\n");
  if (!state.composerDraft.endsWith(text)) {
    const draft = [state.composerDraft, text].filter(Boolean).join("\n\n");
    ctx.store.setState({ ...editDraft(state, draft), prediction: undefined });
  }
  if (intent.closePanel) ctx.store.setState({ summaryOpen: false });
  ctx.showToast(ctx.i18n.t("web:threads.returned"));
}

function checkedStart(ctx: ControllerContext, state: StaveState, task: SubagentActivityItem) {
  const choice = threadChoice(state.projectThreads, task);
  const target = task.proposal?.targetSessionId;
  if (target && !projectChild(state, target)) throw new Error(ctx.i18n.t("web:threads.changed"));
  const cli = state.clis.find((c) => c.id === task.toolId);
  if (
    !cli?.enabled ||
    !cli.found ||
    !modelAvailable(state, target || state.activeSessionId, task.toolId, choice)
  )
    throw new Error(ctx.i18n.t("web:composer.modelUnavailable"));
  const note = choice.note.trim();
  if (new TextEncoder().encode(note).length > threadNoteLimit)
    throw new Error(ctx.i18n.t("web:threads.noteLimit"));
  return { proposalId: task.id, model: choice.model, effort: choice.effort, note };
}

function checkedBatch(ctx: ControllerContext, state: StaveState, ids: readonly string[]) {
  const rows = projectThreads(state);
  const selected = rows.filter((row) => ids.includes(row.id));
  const tasks = ids.flatMap((id) => {
    const row = selected.find((r) => r.id === id);
    if (!row?.suggestion || !readyToStart(row)) return [];
    return [row.suggestion];
  });
  if (
    selected.length !== ids.length ||
    tasks.length !== ids.length ||
    !compatibleAssignments(selected)
  )
    throw new Error(ctx.i18n.t("web:threads.changed"));
  return tasks;
}

async function startThreads(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.startThreads">
) {
  const state = ctx.store.getState();
  const main = activeMain(state, intent.viewKey);
  if (!main || state.composerSending || state.composerReview) return;
  if (state.isStreaming || state.stopBySession[main.id] || state.pendingReceipts[main.id])
    throw new Error(ctx.i18n.t("web:thread.waitTurn"));
  if (!state.connected) throw new Error(ctx.i18n.t("web:threads.disconnected"));
  const tasks = checkedBatch(ctx, state, intent.ids);
  const threadStarts = tasks.map((task) => checkedStart(ctx, state, task));
  const titles = tasks.map((t) => t.role).join(" · ");
  const prompt = ctx.i18n.t("web:threads.started", { titles });
  const selection = revisionSelection(state, main);
  if (!modelAvailable(state, main.id, main.cli, selection))
    throw new Error(ctx.i18n.t("web:composer.modelUnavailable"));
  ctx.store.setState({ composerSending: true });
  try {
    await sendWithReceipt(ctx, main.id, crypto.randomUUID(), {
      ...startRequest(main),
      ...selection,
      prompt,
      threadStarts,
    });
  } finally {
    updateSessionView(ctx.store, intent.viewKey, () => ({ composerSending: false }));
  }
}

function startRequest(main: SessionSummary) {
  const toolId = parseNonEmptyTrimmed(main.cli);
  if (!toolId) throw new Error("Missing project runtime");
  return {
    toolId,
    expectedRevision: main.revision,
    workspaceMode: "start_threads",
    collaborationMode: "default" as const,
    allowPrediction: false,
    attachments: [],
    attachmentNames: [],
    mountedSkills: [],
    mountedMcps: [],
  };
}

export function projectThreadHandlers(ctx: ControllerContext): ProjectThreadHandlers {
  return {
    "project.threads": (intent) => setPane(ctx, intent),
    "project.threadOptions": (intent) => changeOptions(ctx, intent),
    "project.returnThread": (intent) => stageResult(ctx, intent),
    "project.startThreads": (intent) =>
      runWithErrorToast(ctx, ctx.i18n.t("web:threads.startFailed"), () =>
        startThreads(ctx, intent)
      ),
  };
}
