import {
  ClefOp,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  type DiffFileSummary,
  type WorkspaceLayoutMode,
} from "@solir/protocol";
import { mapDiffFile } from "../clef/catalogMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import {
  ensureInitialNewTab,
  ensureWorkspaceTabForWorkbench,
  normalizePinnedDestinations,
  type PinnedDestinationId,
  type PrimaryTab,
  type StaveState,
} from "../state/store";
import type { ControllerContext } from "./types";
import { persistLayoutModeOnly } from "./workspaceTabsRpc";

export type AdeNavigationHandlers = Pick<
  ParsedIntentRegistry,
  "ade.setMode" | "ade.selectDestination" | "ade.setPinnedDestinations" | "ade.setReviewRailOpen"
>;

const DESTINATION_BY_PRIMARY_TAB: Readonly<Record<PrimaryTab, PinnedDestinationId>> = {
  chat: "home",
  automation: "automation",
  employees: "agents",
  market: "market",
  settings: "settings",
};

export function destinationForPrimaryTab(tab: PrimaryTab): PinnedDestinationId {
  return DESTINATION_BY_PRIMARY_TAB[tab];
}

const DESTINATION_STATE_PATCH: Readonly<Record<PinnedDestinationId, Partial<StaveState>>> = {
  home: {
    activeTab: "chat",
    activeDestination: "home",
    reviewRailOpen: false,
    settingsDialogOpen: false,
    mobileDrawerOpen: false,
  },
  review: {
    activeTab: "chat",
    activeDestination: "review",
    reviewRailOpen: true,
    settingsDialogOpen: false,
  },
  automation: {
    activeTab: "automation",
    activeDestination: "automation",
    reviewRailOpen: false,
    settingsDialogOpen: false,
    mobileDrawerOpen: false,
  },
  agents: {
    activeTab: "employees",
    activeDestination: "agents",
    reviewRailOpen: false,
    settingsDialogOpen: false,
    mobileDrawerOpen: false,
  },
  market: {
    activeTab: "market",
    activeDestination: "market",
    reviewRailOpen: false,
    settingsDialogOpen: false,
    mobileDrawerOpen: false,
  },
  skills: {
    activeTab: "market",
    activeDestination: "market",
    reviewRailOpen: false,
    settingsDialogOpen: false,
    mobileDrawerOpen: false,
  },
  mcp: {
    activeTab: "market",
    activeDestination: "market",
    reviewRailOpen: false,
    settingsDialogOpen: false,
    mobileDrawerOpen: false,
  },
  settings: {
    activeTab: "settings",
    activeDestination: "settings",
    reviewRailOpen: false,
    settingsDialogOpen: true,
    mobileDrawerOpen: false,
  },
};

export function resolveNextLayoutForToggle(
  nextOpen: boolean,
  currentMode: WorkspaceLayoutMode
): WorkspaceLayoutMode {
  if (!nextOpen) return "chat";
  if (currentMode === "full") return "full";
  return "split";
}

function syncWorkbenchLayoutIfChanged(ctx: ControllerContext, prevMode: WorkspaceLayoutMode): void {
  const nextMode = ctx.store.getState().workspaceLayoutMode;
  if (nextMode !== prevMode) persistLayoutModeOnly(ctx, nextMode);
}

export function handleToggleWorkbench(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ui.toggleWorkbench">
): void {
  const prevMode = ctx.store.getState().workspaceLayoutMode;
  ctx.store.setState((s) => {
    if (!intent.tab && s.workspaceLayoutMode === "full") {
      return { workbenchOpen: true, workspaceLayoutMode: "split", sideChatOpen: false };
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
  syncWorkbenchLayoutIfChanged(ctx, prevMode);
}

export function handleSetWorkbenchTab(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ui.setWorkbenchTab">
): void {
  const prevMode = ctx.store.getState().workspaceLayoutMode;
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
  syncWorkbenchLayoutIfChanged(ctx, prevMode);
}

function collectReviewProjectIds(state: StaveState): readonly string[] {
  const ordered: string[] = [];
  if (state.activeProjectId) ordered.push(state.activeProjectId);
  for (const project of state.projects) {
    if (project.archived || ordered.includes(project.id)) continue;
    ordered.push(project.id);
  }
  return ordered;
}

function appendUniqueDiffFiles(
  merged: DiffFileSummary[],
  seen: Set<string>,
  files: readonly DiffFileSummary[]
): void {
  for (const file of files) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    merged.push(file);
  }
}

function mergeProjectDiffs(
  results: readonly PromiseSettledResult<readonly DiffFileSummary[]>[]
): readonly DiffFileSummary[] {
  const seen = new Set<string>();
  const merged: DiffFileSummary[] = [];
  for (const res of results) {
    if (res.status !== "fulfilled") continue;
    appendUniqueDiffFiles(merged, seen, res.value);
  }
  return merged;
}

async function refreshReviewDiffs(ctx: ControllerContext): Promise<void> {
  const state = ctx.store.getState();
  const projectIds = collectReviewProjectIds(state);
  if (projectIds.length === 0) return;

  const settled = await Promise.allSettled(
    projectIds.map(async (projectId) => {
      const res = await ctx.clef.call({
        op: ClefOp.PROJECT_DIFF,
        reqSchema: ProjectDiffRequestSchema,
        reqInit: { projectId, sessionId: state.activeSessionId },
        resSchema: ProjectDiffResponseSchema,
      });
      return res.files.map(mapDiffFile);
    })
  );

  const hasFulfilled = settled.some((item) => item.status === "fulfilled");
  if (!hasFulfilled) return;
  ctx.store.setState({ diffs: mergeProjectDiffs(settled) });
}

export function createAdeNavigationHandlers(ctx: ControllerContext): AdeNavigationHandlers {
  return {
    "ade.setMode": (intent) =>
      ctx.store.setState((s) => {
        let nextDest = s.activeDestination;
        if (intent.mode === "chat") {
          nextDest = "home";
        }
        return {
          adeMode: intent.mode,
          reviewRailOpen: intent.mode === "code" && s.reviewRailOpen,
          activeDestination: nextDest,
        };
      }),
    "ade.selectDestination": (intent) => {
      ctx.store.setState(DESTINATION_STATE_PATCH[intent.destination]);
      if (intent.destination === "review") {
        return refreshReviewDiffs(ctx);
      }
    },
    "ade.setPinnedDestinations": (intent) =>
      ctx.store.setState({
        pinnedDestinations: normalizePinnedDestinations(intent.destinations),
      }),
    "ade.setReviewRailOpen": (intent) => {
      ctx.store.setState((s) => {
        let nextDest = s.activeDestination;
        if (intent.open) {
          nextDest = "review";
        } else if (s.activeDestination === "review") {
          nextDest = "home";
        }
        return {
          reviewRailOpen: intent.open,
          activeDestination: nextDest,
        };
      });
      if (intent.open) {
        return refreshReviewDiffs(ctx);
      }
    },
  };
}
