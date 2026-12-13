import { LOCALE_STORAGE_KEY, resolveLocale } from "@solir/i18n";
import { ClefOp, LocaleSettingsSchema } from "@solir/protocol";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { ensureInitialNewTab, ensureWorkspaceTabForWorkbench } from "../state/store";
import {
  createAdeNavigationHandlers,
  destinationForPrimaryTab,
  resolveNextLayoutForToggle,
  type AdeNavigationHandlers,
} from "./adeNavigationHelpers";
import { isSessionCliLocked, resolveCliSelection, resolveEffortForModel } from "./cliSelection";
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
  | "nav.setSettingsSection"
  | "nav.setSearch"
  | "nav.setCli"
  | "nav.setModel"
  | "nav.setEffort"
  | "ui.toggleSidebar"
  | "ui.setMobileDrawer"
  | "ui.toggleWorkbench"
  | "ui.setWorkbenchTab"
  | "ui.toggleSideChat"
  | "ui.setSpotlight"
  | "ui.setNewProjectDialog"
  | "ui.setSettingsDialog"
  | "ui.setTheme"
  | "ui.setConversationDetailMode"
  | "ui.setFollowUpQueueMode"
  | "ui.setLocale"
  | "ui.setViewportClass"
  | "ui.clearToast"
  | "ui.copyText"
  | "ui.notify"
  | "cache.evict"
> &
  AdeNavigationHandlers;

function withLockedSession(
  locks: Readonly<Record<string, true>>,
  sessionId: string
): Readonly<Record<string, true>> {
  if (!sessionId) return locks;
  return { ...locks, [sessionId]: true };
}

function handleSetCli(ctx: ControllerContext, cli: string): void {
  const state = ctx.store.getState();
  if (isSessionCliLocked(state)) return;
  const patch = resolveCliSelection(state.clis, cli);
  if (!patch) return;
  const nextLocks = withLockedSession(state.cliLockedBySession, state.activeSessionId);
  ctx.store.setState({ ...patch, cliLockedBySession: nextLocks });
  ctx.showToast(`Coordinator switched to ${patch.selectedCli}`);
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

function handleToggleWorkbench(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ui.toggleWorkbench">
): void {
  ctx.store.setState((s) => {
    if (!intent.tab && s.workspaceLayoutMode === "full") {
      return {
        workbenchOpen: true,
        workspaceLayoutMode: "split",
        sideChatOpen: false,
      };
    }
    const nextOpen = Boolean(intent.tab) || !s.workbenchOpen;
    const nextMode = resolveNextLayoutForToggle(nextOpen, s.workspaceLayoutMode);
    if (!nextOpen) {
      return {
        workbenchOpen: false,
        workbenchTab: intent.tab ?? s.workbenchTab,
        workspaceLayoutMode: nextMode,
        sideChatOpen: false,
      };
    }
    let ensured = ensureInitialNewTab(s.workspaceTabs, s.activeWorkspaceTabId, s.activeProjectId);
    if (intent.tab) {
      ensured = ensureWorkspaceTabForWorkbench(s.workspaceTabs, intent.tab, s.activeProjectId);
    }
    return {
      workbenchOpen: true,
      workbenchTab: intent.tab ?? s.workbenchTab,
      workspaceLayoutMode: nextMode,
      workspaceTabs: ensured.tabs,
      activeWorkspaceTabId: ensured.activeTabId,
      sideChatOpen: false,
    };
  });
}

function handleSetWorkbenchTab(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ui.setWorkbenchTab">
): void {
  ctx.store.setState((s) => {
    const ensured = ensureWorkspaceTabForWorkbench(s.workspaceTabs, intent.tab, s.activeProjectId);
    return {
      workbenchTab: intent.tab,
      workbenchOpen: true,
      workspaceLayoutMode: resolveNextLayoutForToggle(true, s.workspaceLayoutMode),
      workspaceTabs: ensured.tabs,
      activeWorkspaceTabId: ensured.activeTabId,
      sideChatOpen: false,
    };
  });
}

function handleSetSettingsDialog(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ui.setSettingsDialog">
): void {
  ctx.store.setState((s) => {
    if (intent.open) {
      return {
        settingsDialogOpen: true,
        activeTab: "settings",
        activeDestination: "settings",
        reviewRailOpen: false,
      };
    }
    let nextTab = s.activeTab;
    if (s.activeTab === "settings") {
      nextTab = "chat";
    }
    return {
      settingsDialogOpen: false,
      activeTab: nextTab,
      activeDestination: destinationForPrimaryTab(nextTab),
    };
  });
}

export function createUIHandlers(ctx: ControllerContext, clearToastTimer: () => void): UIHandlers {
  return {
    "nav.setTab": (intent) =>
      ctx.store.setState({
        activeTab: intent.tab,
        activeDestination: destinationForPrimaryTab(intent.tab),
        reviewRailOpen: false,
        settingsDialogOpen: intent.tab === "settings",
        mobileDrawerOpen: false,
      }),
    "nav.setSettingsSection": (intent) =>
      ctx.store.setState({
        activeTab: "settings",
        activeDestination: "settings",
        reviewRailOpen: false,
        settingsDialogOpen: true,
        settingsSection: intent.section,
      }),
    "nav.setSearch": (intent) => ctx.store.setState({ searchQuery: intent.query }),
    "nav.setCli": (intent) => handleSetCli(ctx, intent.cli),
    "nav.setModel": (intent) => handleSetModel(ctx, intent.model),
    "nav.setEffort": (intent) => ctx.store.setState({ selectedEffort: intent.effort }),
    "ui.toggleSidebar": () =>
      ctx.store.setState((s) => ({ sidebarOpenDesktop: !s.sidebarOpenDesktop })),
    "ui.setMobileDrawer": (intent) => ctx.store.setState({ mobileDrawerOpen: intent.open }),
    "ui.toggleWorkbench": (intent) => handleToggleWorkbench(ctx, intent),
    "ui.setWorkbenchTab": (intent) => handleSetWorkbenchTab(ctx, intent),
    "ui.toggleSideChat": () =>
      ctx.store.setState((s) => {
        const nextSideChatOpen = !s.sideChatOpen;
        let nextWorkbenchTab = s.workbenchTab;
        if (!nextSideChatOpen && s.workbenchTab === "sidechat") {
          nextWorkbenchTab = "diff";
        }
        return {
          sideChatOpen: nextSideChatOpen,
          workbenchOpen: s.sideChatOpen && s.workbenchOpen,
          workbenchTab: nextWorkbenchTab,
        };
      }),
    "ui.setSpotlight": (intent) => ctx.store.setState({ spotlightOpen: intent.open }),
    "ui.setNewProjectDialog": (intent) => ctx.store.setState({ newProjectDialogOpen: intent.open }),
    "ui.setSettingsDialog": (intent) => handleSetSettingsDialog(ctx, intent),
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
      ctx.store.setState((s) => {
        const shrinkingFromWide =
          s.capabilities.viewportClass === "wide" && intent.viewportClass !== "wide";
        return {
          workbenchOpen: !shrinkingFromWide && s.workbenchOpen,
          sideChatOpen: !shrinkingFromWide && s.sideChatOpen,
          capabilities: { ...s.capabilities, viewportClass: intent.viewportClass },
        };
      }),
    "ui.clearToast": () => {
      clearToastTimer();
      ctx.store.setState({ toastMessage: null });
    },
    "ui.copyText": (intent) => handleCopyText(ctx, intent),
    "ui.notify": (intent) => {
      ctx.native.hostUI.notify(intent.title, intent.body);
    },
    "cache.evict": async (intent) => {
      await ctx.native.cache.evict(intent.handle);
    },
    ...createAdeNavigationHandlers(ctx),
  };
}
