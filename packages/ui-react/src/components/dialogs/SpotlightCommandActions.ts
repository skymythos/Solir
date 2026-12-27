import type { KeyboardEvent } from "react";
import type { SpotlightItem } from "./SpotlightCommandModel";
import type { SessionSearchHitSummary } from "@solir/protocol";
import type { IntentDispatcher } from "@solir/stave";
import type { TranslateFn } from "../../i18n";
import type { SpotlightAction } from "./SpotlightCommandSources";

interface ExecuteSpotlightContext {
  readonly dispatch: IntentDispatcher["dispatch"];
  readonly activeSessionId: string;
  readonly selectedCli: string;
  readonly t: TranslateFn;
  readonly focusChat?: (goal: "side" | "toggle") => void;
}

type ActionExecutorMap = {
  readonly [K in SpotlightAction["kind"]]: (
    action: Extract<SpotlightAction, { readonly kind: K }>,
    ctx: ExecuteSpotlightContext
  ) => void;
};

export async function openHistoryHit(
  dispatch: IntentDispatcher["dispatch"],
  hit: SessionSearchHitSummary,
  query: string
) {
  await dispatch({ kind: "session.select", sessionId: hit.sessionId });
  if (!hit.blockId) return;
  const exact = hit.snippet.toLowerCase().includes(query.toLowerCase());
  await dispatch({
    kind: "conversation.find",
    action: "jump",
    sessionId: hit.sessionId,
    blockId: hit.blockId,
    epoch: hit.epoch,
    eventSeq: hit.eventSeq,
    ...(exact && { query }),
  });
}

const ACTION_EXECUTORS: ActionExecutorMap = {
  "project.select": (action, ctx) =>
    void ctx.dispatch({ kind: "project.select", projectId: action.projectId }),
  "session.hit": ({ hit, query }, ctx) => void openHistoryHit(ctx.dispatch, hit, query),
  "session.select": (action, ctx) =>
    void ctx.dispatch({ kind: "session.select", sessionId: action.sessionId }),
  "file.open": (action, ctx) => {
    void ctx.dispatch({
      kind: "project.readFile",
      projectId: action.projectId,
      path: action.path,
    });
  },
  "workspaceTab.select": (action, ctx) =>
    void ctx.dispatch({ kind: "workspaceTab.select", tabId: action.tabId }),
  "settings.section": (action, ctx) =>
    void ctx.dispatch({ kind: "nav.setSettingsSection", section: action.section }),
  "sandbox.profile": (action, ctx) =>
    void ctx.dispatch({ kind: "sandbox.profileSetActive", profileId: action.profileId }),
  "automation.run": (action, ctx) =>
    void ctx.dispatch({ kind: "automation.run", automationId: action.automationId }),
  "host.open": (action, ctx) => {
    if (action.app) {
      void ctx.dispatch({ kind: "workspace.openInHost", path: action.path, app: action.app });
      return;
    }
    void ctx.dispatch({ kind: "workspace.openInHost", path: action.path });
  },
  "action.newChat": (_action, ctx) =>
    void ctx.dispatch({ kind: "session.create", title: ctx.t("spotlight.newQuickChatTitle") }),
  "action.openSideChat": (_, ctx) => void ctx.dispatch({ kind: "sidechat.open" }),
  "action.focusSideChat": (action, ctx) => {
    void ctx.dispatch({ kind: "workspaceTab.select", tabId: action.tabId });
    ctx.focusChat?.("side");
  },
  "action.toggleChatFocus": (_, ctx) => ctx.focusChat?.("toggle"),
  "action.openDiff": (_action, ctx) =>
    void ctx.dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" }),
  "action.openCleanup": (_action, ctx) =>
    void ctx.dispatch({ kind: "nav.setSettingsSection", section: "archive" }),
  "action.newEmployee": (_action, ctx) =>
    void ctx.dispatch({ kind: "ui.setEmployeeEditor", open: true }),
  "action.newAutomation": (_action, ctx) =>
    void ctx.dispatch({ kind: "ui.setAutomationEditor", open: true }),
  "action.openSettings": (_action, ctx) =>
    void ctx.dispatch({ kind: "nav.setTab", tab: "settings" }),
  "chat.ask": (action, ctx) => {
    void ctx.dispatch({ kind: "nav.setTab", tab: "chat" });
    void ctx.dispatch({ kind: "composer.seedDraft", text: action.prompt });
  },
};

export function executeSpotlightAction(
  action: SpotlightAction,
  ctx: ExecuteSpotlightContext
): void {
  const executor = ACTION_EXECUTORS[action.kind] as (
    a: SpotlightAction,
    c: ExecuteSpotlightContext
  ) => void;
  executor(action, ctx);
}

const imeKeyCode = 229;

function isImeComposingEvent(e: KeyboardEvent<HTMLInputElement>): boolean {
  return Boolean(e.nativeEvent.isComposing || e.keyCode === imeKeyCode);
}

export function handleSpotlightKey(props: {
  readonly e: KeyboardEvent<HTMLInputElement>;
  readonly count: number;
  readonly clampedIndex: number;
  readonly activeItem: SpotlightItem | null;
  readonly onSelectIndex: (idx: number) => void;
  readonly onRunItem: (item: SpotlightItem | null) => void;
  readonly onClose: () => void;
}): void {
  const { e, count, clampedIndex } = props;
  if (isImeComposingEvent(e)) return;
  if (e.key === "ArrowDown" && count > 0) {
    e.preventDefault();
    props.onSelectIndex((clampedIndex + 1) % count);
    return;
  }
  if (e.key === "ArrowUp" && count > 0) {
    e.preventDefault();
    props.onSelectIndex((clampedIndex - 1 + count) % count);
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    props.onRunItem(props.activeItem);
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    props.onClose();
  }
}
