import { LOCALE_STORAGE_KEY, resolveLocale } from "@solir/i18n";
import { ClefOp, LocaleSettingsSchema } from "@solir/protocol";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { refreshDiffQuiet, resolveWorkspaceSessionId } from "./workspaceOpsRefresh";
import {
  isSessionCliLocked,
  resolveCliSelection,
  resolveEffortForModel,
} from "../state/cliSelection";
import { toggleWorkbench, toggleSideChat } from "./workspaceTabsController";
import { loadProjectMemory } from "./projectMemoryHelpers";
import { loadProjectArtifacts } from "./projectArtifactsHelpers";
import { handleDagRefresh } from "./orchestrationDagHelpers";
import { saveWidth } from "../state/panelStorage";
import type { ControllerContext } from "./types";

function applySetLocale(ctx: ControllerContext, intent: ParsedIntentByKind<"ui.setLocale">): void {
  const resolved = resolveLocale(intent.preference);
  if (intent.preference === "system") {
    ctx.native.storage.remove(LOCALE_STORAGE_KEY);
  } else {
    ctx.native.storage.setString(LOCALE_STORAGE_KEY, intent.preference);
  }
  const nextPrefSeq = ctx.store.getState().localePrefSeq + 1;
  void ctx.i18n.changeLanguage(resolved);
  ctx.store.setState({
    localePreference: intent.preference,
    resolvedLocale: resolved,
    localePrefSeq: nextPrefSeq,
  });
  void ctx.clef
    .call({
      op: ClefOp.SETTINGS_SET_LOCALE,
      reqSchema: LocaleSettingsSchema,
      reqInit: { locale: resolved, prefSeq: BigInt(nextPrefSeq) },
      resSchema: LocaleSettingsSchema,
    })
    .catch(() => null);
}

type UIHandlers = Pick<
  ParsedIntentRegistry,
  | "nav.setTab"
  | "nav.openProjectOverview"
  | "ui.dismissThreadTab"
  | "nav.setSettingsSection"
  | "nav.setSearch"
  | "nav.setCli"
  | "nav.setModel"
  | "nav.setEffort"
  | "ui.setPanelWidth"
  | "ui.toggleSidebar"
  | "ui.setMobileDrawer"
  | "ui.toggleWorkbench"
  | "ui.setWorkbenchTab"
  | "ui.toggleSideChat"
  | "ui.setSpotlight"
  | "ui.setNewProjectDialog"
  | "ui.setReviewRailOpen"
  | "ui.setTheme"
  | "ui.setConversationDetailMode"
  | "ui.setFollowUpQueueMode"
  | "ui.setLocale"
  | "ui.setViewportClass"
  | "ui.clearToast"
  | "ui.copyText"
  | "ui.notify"
  | "cache.evict"
>;

function handleSetCli(ctx: ControllerContext, cli: string): void {
  const state = ctx.store.getState();
  if (isSessionCliLocked(state)) return;
  const patch = resolveCliSelection(state.clis, cli);
  if (!patch) return;
  ctx.store.setState(patch);
}

function handleSetModel(ctx: ControllerContext, model: string): void {
  const state = ctx.store.getState();
  const cliEntry = state.clis.find((c) => c.id === state.selectedCli);
  const nextEffort = resolveEffortForModel(cliEntry, model, state.selectedEffort);
  ctx.store.setState({ selectedModel: model, selectedEffort: nextEffort });
}

function handleSetTheme(ctx: ControllerContext, intent: ParsedIntentByKind<"ui.setTheme">): void {
  ctx.native.hostUI.setColorScheme(intent.preference);
  if (intent.preference === "system") {
    ctx.native.storage.remove("color-scheme");
  } else {
    ctx.native.storage.setString("color-scheme", intent.preference);
  }
  ctx.store.setState({ themePreference: intent.preference });
}

async function handleCopyText(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ui.copyText">
): Promise<void> {
  await ctx.native.hostUI.copyToClipboard(intent.text);
  if (intent.label) {
    ctx.showToast(`Copied ${intent.label}`);
    return;
  }
  ctx.showToast("Copied to clipboard");
}

async function setReviewRailOpen(ctx: ControllerContext, open: boolean): Promise<void> {
  if (!open) {
    ctx.store.setState({ reviewRailOpen: false });
    return;
  }
  ctx.store.setState({ activeTab: "chat", reviewRailOpen: true });
  const state = ctx.store.getState();
  const projectId = state.activeProjectId;
  if (!projectId) return;
  await refreshDiffQuiet(ctx, projectId, resolveWorkspaceSessionId(state, projectId, undefined));
}

async function openProjectOverview(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"nav.openProjectOverview">
): Promise<void> {
  const { activeProjectId: projectId } = ctx.store.getState();
  if (!projectId) return;
  ctx.store.setState({
    activeTab: "chat",
    projectOverview: intent.section,
    mobileDrawerOpen: false,
    reviewRailOpen: false,
  });
  if (intent.section === "memory") return loadProjectMemory(ctx, projectId);
  if (intent.section === "dag") return handleDagRefresh(ctx, projectId);
  return loadProjectArtifacts(ctx, projectId);
}

export function createUIHandlers(ctx: ControllerContext, clearToastTimer: () => void): UIHandlers {
  return {
    "nav.openProjectOverview": (intent) => openProjectOverview(ctx, intent),
    "ui.dismissThreadTab": ({ sessionId }) =>
      ctx.store.setState((s) => {
        if (s.closedThreadTabs.includes(sessionId)) return s;
        return { closedThreadTabs: [...s.closedThreadTabs, sessionId] };
      }),
    "nav.setTab": (intent) =>
      ctx.store.setState({
        activeTab: intent.tab,
        projectOverview: null,
        reviewRailOpen: false,
        mobileDrawerOpen: false,
      }),
    "nav.setSettingsSection": (intent) =>
      ctx.store.setState({
        activeTab: "settings",
        reviewRailOpen: false,
        settingsSection: intent.section,
      }),
    "nav.setSearch": (intent) => ctx.store.setState({ searchQuery: intent.query }),
    "nav.setCli": (intent) => handleSetCli(ctx, intent.cli),
    "nav.setModel": (intent) => handleSetModel(ctx, intent.model),
    "nav.setEffort": (intent) => ctx.store.setState({ selectedEffort: intent.effort }),
    "ui.setPanelWidth": ({ side, width }) =>
      ctx.store.setState(saveWidth(ctx.viewStorage, side, width)),
    "ui.toggleSidebar": () =>
      ctx.store.setState((s) => ({ sidebarOpenDesktop: !s.sidebarOpenDesktop })),
    "ui.setMobileDrawer": (intent) => ctx.store.setState({ mobileDrawerOpen: intent.open }),
    "ui.toggleWorkbench": (intent) => toggleWorkbench(ctx, intent.tab),
    "ui.setWorkbenchTab": (intent) => toggleWorkbench(ctx, intent.tab),
    "ui.toggleSideChat": (intent) => toggleSideChat(ctx, intent.quote),
    "ui.setSpotlight": (intent) => ctx.store.setState({ spotlightOpen: intent.open }),
    "ui.setNewProjectDialog": (intent) => ctx.store.setState({ newProjectDialogOpen: intent.open }),
    "ui.setReviewRailOpen": (intent) => setReviewRailOpen(ctx, intent.open),
    "ui.setTheme": (intent) => handleSetTheme(ctx, intent),
    "ui.setConversationDetailMode": (intent) => {
      ctx.native.storage.setString("conversation-detail-mode", intent.mode);
      ctx.store.setState({ conversationDetailMode: intent.mode });
    },
    "ui.setFollowUpQueueMode": (intent) => {
      ctx.native.storage.setString("follow-up-queue-mode", intent.mode);
      ctx.store.setState({ followUpQueueMode: intent.mode });
    },
    "ui.setLocale": (intent) => applySetLocale(ctx, intent),
    "ui.setViewportClass": (intent) =>
      ctx.store.setState((s) => ({
        workbenchDrawerOpen: false,
        capabilities: { ...s.capabilities, viewportClass: intent.viewportClass },
      })),
    "ui.clearToast": () => {
      clearToastTimer();
      ctx.store.setState({ toastMessage: null });
    },
    "ui.copyText": (intent) => handleCopyText(ctx, intent),
    "ui.notify": (intent) => {
      ctx.native.hostUI.notify(intent.title, intent.body);
    },
    "cache.evict": async (intent) => {
      await ctx.clef.evictBlob(intent.handle);
    },
  };
}
