import { sideChatCommand } from "../types/composer";
import { draftPrompt } from "../state/composerReferences";
import type { SessionSummary, QueuedMessageItem } from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { parseNonEmptyTrimmed } from "../types/values";
import { updateSessionView } from "../state/sessionView";
import { sideChatStore } from "../state/sideChatView";
import { acceptsComposerSelection } from "../state/cliSelection";
import type { StaveState } from "../state/types";
import type { WorkspaceTabDescriptor } from "../types/workspace";
import { isWorkspaceLauncher, upsertWorkspaceTabLocal } from "../state/workspaceTabs";
import { handleSessionSteer } from "./followUpController";
import { createBranch } from "./sessionBranch";
import { clearSentDraft, composerMcps } from "./sendDraft";
import { showErrorToast, type ControllerContext } from "./types";

type Open = ParsedIntentByKind<"sidechat.open">;
type Send = (ctx: ControllerContext, intent: ParsedIntentByKind<"chat.send">) => Promise<void>;

export function canStartSideChat(s: StaveState) {
  const parent = s.sessions.find((row) => row.id === s.activeSessionId);
  if (
    !parent ||
    parent.sideChat ||
    parent.archived ||
    parent.sshHostId ||
    parent.executionEnv === "remote"
  )
    return;
  return parent;
}

function canReplace(tab?: WorkspaceTabDescriptor) {
  if (tab?.kind === "sidechat") return tab.sideStatus !== "opening";
  return isWorkspaceLauncher(tab);
}
function nextTab(state: StaveState, replace?: WorkspaceTabDescriptor) {
  return {
    id: replace?.id ?? "sidechat-" + crypto.randomUUID(),
    order: replace?.order ?? state.workspaceTabs.length,
    openerTabId: replace?.openerTabId ?? state.activeWorkspaceTabId,
  };
}
function sideTab(state: StaveState, intent: Open): WorkspaceTabDescriptor | undefined {
  const tabs = state.workspaceTabs;
  const existing = tabs.find(
    (t) => t.kind === "sidechat" && t.targetId && t.targetId === intent.targetId
  );
  if (existing) return existing;
  const replace = tabs.find((tab) => tab.id === intent.replaceTabId);
  if (intent.replaceTabId && !canReplace(replace)) return;
  const tab: WorkspaceTabDescriptor = {
    ...nextTab(state, replace),
    kind: "sidechat",
    title: "sidechat",
    sessionId: state.activeSessionId,
    targetId: intent.targetId,
  };
  if (intent.targetId) return tab;
  return { ...tab, sideStatus: "opening" };
}

function presentChat(ctx: ControllerContext, state: StaveState, tab: WorkspaceTabDescriptor) {
  let workspaceLayoutMode = state.workspaceLayoutMode;
  if (workspaceLayoutMode === "chat") workspaceLayoutMode = "split";
  ctx.store.setState({
    workspaceTabs: upsertWorkspaceTabLocal(state.workspaceTabs, tab),
    activeWorkspaceTabId: tab.id,
    workspaceLayoutMode,
    workbenchDrawerOpen: true,
  });
}

function finishOpening(ctx: ControllerContext, key: string, id: string, child?: SessionSummary) {
  const replace = (tab: WorkspaceTabDescriptor): WorkspaceTabDescriptor => {
    if (tab.id !== id || tab.sideStatus !== "opening") return tab;
    if (!child) return { ...tab, sideStatus: "failed" };
    return { ...tab, sideStatus: undefined, targetId: child.id };
  };
  updateSessionView(ctx.store, key, (view) => {
    return {
      workspaceTabs: view.workspaceTabs.map(replace),
      closedTabUndoStack: view.closedTabUndoStack.map(replace),
    };
  });
}

async function deliverQueue(
  ctx: ControllerContext,
  child: SessionSummary,
  queued: QueuedMessageItem
) {
  const sessionId = parseNonEmptyTrimmed(child.id);
  const queueItemId = parseNonEmptyTrimmed(queued.id);
  const prompt = parseNonEmptyTrimmed(queued.prompt);
  if (!sessionId || !queueItemId || !prompt) return;
  await handleSessionSteer(ctx, {
    kind: "session.steer",
    queueItemId,
    sessionId,
    prompt,
    idempotencyKey: parseNonEmptyTrimmed(crypto.randomUUID()) ?? undefined,
  });
}

function composerSource(state: StaveState, intent: Open) {
  if (!intent.prompt || intent.replaceTabId) return false;
  const draft = draftPrompt(state.composerDraft, state.composerReferences).trim();
  return /^\/side\s+/.test(draft) && draft.slice(sideChatCommand.length).trim() === intent.prompt;
}

function seedChatDraft(
  ctx: ControllerContext,
  store: ControllerContext["store"],
  { state: initial, intent, composer }: ChatSource,
  prompt: string
) {
  const draft = { composerReferences: [], composerDraft: prompt, composerDraftNonce: 1 };
  if (composer) {
    store.setState({
      ...draft,
      selectedModel: initial.selectedModel,
      selectedEffort: initial.selectedEffort,
      composerQuote: initial.composerQuote,
      composerQuoteNonce: initial.composerQuoteNonce,
      composerAttachments: initial.composerAttachments,
      composerPreviews: initial.composerPreviews,
      pendingAttachments: initial.pendingAttachments,
      composerMountedSkills: initial.composerMountedSkills,
      composerMountedMcps: composerMcps(initial),
      collaborationMode: initial.collaborationMode,
    });
    clearSentDraft(ctx.store, initial);
    return;
  }
  store.setState(draft);
  if (!intent.replaceTabId) return;
  updateSessionView(ctx.store, initial.sessionViewKey, (view) => {
    if (view.sideChatDraft === initial.sideChatDraft && view.sideChatDraft.trim() === prompt)
      return { sideChatDraft: "" };
  });
}

function setQuote(
  store: ControllerContext["store"],
  intent: Open,
  initial: StaveState,
  child: SessionSummary
) {
  if (intent.quote)
    store.setState({
      composerQuote: {
        text: intent.quote,
        role: "assistant",
        blockId: intent.blockId ?? "",
        sourceLabel: initial.sessions.find((x) => x.id === child.parentSessionId)?.title ?? "",
        nonce: 1,
      },
      composerQuoteNonce: 1,
    });
}
async function initializeChat(
  ctx: ControllerContext,
  child: SessionSummary,
  source: ChatSource,
  send?: Send
) {
  const { state: initial, intent, composer } = source;
  const store = sideChatStore(ctx.store, child, ctx.viewStorage);
  const prompt = parseNonEmptyTrimmed(intent.prompt ?? "");
  const cli = parseNonEmptyTrimmed(child.cli);
  const sessionId = parseNonEmptyTrimmed(child.id);
  const idempotencyKey = parseNonEmptyTrimmed(crypto.randomUUID());
  setQuote(store, intent, initial, child);
  if (!prompt || !send || !sessionId || !cli || !idempotencyKey) return;
  if (composer && !acceptsComposerSelection(ctx.store.getState(), child, initial))
    return ctx.showToast(ctx.i18n.t("web:composer.modelUnavailable"));
  seedChatDraft(ctx, store, source, prompt);
  await send({ ...ctx, store }, { kind: "chat.send", sessionId, prompt, cli, idempotencyKey });
}

function parentSequence(state: StaveState, parent: SessionSummary, blockId?: string) {
  if (!blockId) return parent.lastSeq;
  const block = state.blocksById[blockId];
  if (block?.sessionId !== parent.id || !block.meta?.eventSeq) return;
  return block.meta.eventSeq;
}
function sourceAnchor(state: StaveState, intent: Open, parent: SessionSummary) {
  const eventSeq = parentSequence(state, parent, intent.blockId);
  if (eventSeq === undefined) return;
  const queued = state.queuedBySession[parent.id]?.find((item) => item.id === intent.queueItemId);
  if (intent.queueItemId && (!queued || queued.uncertain || queued.workspaceMode === "propose"))
    return;
  return {
    eventSeq,
    blockId: intent.blockId,
    epoch: parent.epoch,
    id: crypto.randomUUID(),
    queued,
  };
}

function unavailableChat(ctx: ControllerContext, state: StaveState) {
  if (state.sessions.some((s) => s.id === state.activeSessionId && s.sideChat))
    return ctx.showToast(ctx.i18n.t("web:sidechat.nested"));
  return ctx.showToast(ctx.i18n.t("web:sidechat.needsChat"));
}
function reopenChat(
  ctx: ControllerContext,
  state: StaveState,
  tab: WorkspaceTabDescriptor,
  parent: SessionSummary
) {
  const child = state.sessions.find(
    (item) =>
      item.id === tab.targetId &&
      !item.archived &&
      item.sideChat &&
      item.parentSessionId === parent.id
  );
  if (!child) return ctx.showToast(ctx.i18n.t("web:sidechat.expired"));
  return presentChat(ctx, state, tab);
}

export async function openSideChat(ctx: ControllerContext, intent: Open, send?: Send) {
  const state = ctx.store.getState();
  const parent = canStartSideChat(state);
  if (!parent) return unavailableChat(ctx, state);
  const composer = composerSource(state, intent);
  if (composer && !acceptsComposerSelection(state, parent, state))
    return ctx.showToast(ctx.i18n.t("web:composer.modelUnavailable"));
  const tab = sideTab(state, intent);
  if (!tab) return;
  if (intent.targetId) return reopenChat(ctx, state, tab, parent);
  const anchor = sourceAnchor(state, intent, parent);
  if (!anchor) return ctx.showToast(ctx.i18n.t("web:sidechat.changed"));
  return openSource(ctx, { state, intent, tab, anchor, composer }, send);
}

interface ChatSource {
  readonly state: StaveState;
  readonly composer: boolean;
  readonly intent: Open;
  readonly tab: WorkspaceTabDescriptor;
  readonly anchor: NonNullable<ReturnType<typeof sourceAnchor>>;
}

async function openSource(ctx: ControllerContext, source: ChatSource, send?: Send) {
  const { state, tab, anchor, composer } = source;
  if (composer && (state.composerSending || state.composerReview)) return;
  if (composer) ctx.store.setState({ composerSending: true });
  presentChat(ctx, state, tab);
  try {
    const child = await createBranch(ctx, state.activeSessionId, "side_chat", anchor);
    if (!child.sideChat) throw new Error("Side chat unavailable");
    finishOpening(ctx, state.sessionViewKey, tab.id, child);
    if (anchor.queued) await deliverQueue(ctx, child, anchor.queued);
    else await initializeChat(ctx, child, source, send);
  } catch (error) {
    finishOpening(ctx, state.sessionViewKey, tab.id);
    showErrorToast(ctx, error, ctx.i18n.t("web:sidechat.failed"));
  } finally {
    if (composer)
      updateSessionView(ctx.store, state.sessionViewKey, () => ({ composerSending: false }));
  }
}
