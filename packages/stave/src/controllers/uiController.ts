import { LOCALE_STORAGE_KEY, resolveLocale } from "@solir/i18n";
import { ClefOp, LocaleSettingsSchema } from "@solir/protocol";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { nextModelSelection, isSessionCliLocked, resolveCliSelection } from "../state/cliSelection";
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
  | "ui.toggleSummary"
  | "ui.toggleWorkbench"
  | "ui.setWorkbenchTab"
  | "sidechat.append"
  | "ui.toggleSideChat"
  | "ui.setSpotlight"
  | "ui.setNewProjectDialog"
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

function handleModelSelection(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"nav.setModel"> | ParsedIntentByKind<"nav.setEffort">
): void {
  const state = ctx.store.getState();
  if (isSessionCliLocked(state)) return;
  const selection = nextModelSelection(state, intent);
  if (!selection) {
    ctx.showToast(ctx.i18n.t("web:composer.modelUnavailable"));
    return;
  }
  ctx.store.setState(selection);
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
  try {
    await ctx.native.hostUI.copyToClipboard(intent.text);
    ctx.showToast(ctx.i18n.t("web:stream.copied"));
  } catch {
    ctx.showToast(ctx.i18n.t("web:tool.copyFailed"));
  }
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
        mobileDrawerOpen: false,
      }),
    "nav.setSettingsSection": (intent) =>
      ctx.store.setState({
        activeTab: "settings",
        settingsSection: intent.section,
      }),
    "nav.setSearch": (intent) => ctx.store.setState({ searchQuery: intent.query }),
    "nav.setCli": (intent) => handleSetCli(ctx, intent.cli),
    "nav.setModel": (intent) => handleModelSelection(ctx, intent),
    "nav.setEffort": (intent) => handleModelSelection(ctx, intent),
    "ui.setPanelWidth": ({ side, width }) =>
      ctx.store.setState(saveWidth(ctx.viewStorage, side, width)),
    "ui.toggleSidebar": () =>
      ctx.store.setState((s) => ({ sidebarOpenDesktop: !s.sidebarOpenDesktop })),
    "ui.setMobileDrawer": (intent) => ctx.store.setState({ mobileDrawerOpen: intent.open }),
    "ui.toggleSummary": ({ open }) =>
      ctx.store.setState((s) => ({ summaryOpen: open ?? !s.summaryOpen })),
    "ui.toggleWorkbench": (intent) => toggleWorkbench(ctx, intent.tab),
    "ui.setWorkbenchTab": (intent) => toggleWorkbench(ctx, intent.tab),
    "sidechat.append": ({ blockId }) => {
      const state = ctx.store.getState();
      const block = state.blocksById[blockId];
      const child = state.sessions.find((s) => s.id === block?.sessionId);
      if (
        !child?.sideChat ||
        child.parentSessionId !== state.activeSessionId ||
        child.archived ||
        block?.role !== "assistant" ||
        block.streaming
      )
        return;
      ctx.store.setState({
        composerDraft: [state.composerDraft.trimEnd(), block.content].filter(Boolean).join("\n\n"),
        composerDraftNonce: state.composerDraftNonce + 1,
      });
      ctx.showToast(ctx.i18n.t("web:sidechat.copied"));
    },
    "ui.toggleSideChat": (intent) => toggleSideChat(ctx, intent.quote),
    "ui.setSpotlight": (intent) => ctx.store.setState({ spotlightOpen: intent.open }),
    "ui.setNewProjectDialog": (intent) =>
      ctx.store.setState((state) => ({
        newProjectDialogOpen: intent.open,
        projectRootPreview: null,
        projectDraftRevision: state.projectDraftRevision + 1,
      })),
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
