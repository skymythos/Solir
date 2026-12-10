import type { WorkspaceLayoutMode } from "@solir/protocol";
import type { ParsedIntentRegistry } from "../intents";
import {
  normalizePinnedDestinations,
  type PinnedDestinationId,
  type StaveState,
} from "../state/store";
import type { ControllerContext } from "./types";

export type AdeNavigationHandlers = Pick<
  ParsedIntentRegistry,
  "ade.setMode" | "ade.selectDestination" | "ade.setPinnedDestinations" | "ade.setReviewRailOpen"
>;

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
  agents: {
    activeTab: "employees",
    activeDestination: "agents",
    reviewRailOpen: false,
    settingsDialogOpen: false,
    mobileDrawerOpen: false,
  },
  skills: {
    activeTab: "market",
    activeDestination: "skills",
    reviewRailOpen: false,
    settingsDialogOpen: false,
    mobileDrawerOpen: false,
  },
  mcp: {
    activeTab: "market",
    activeDestination: "mcp",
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
    },
    "ade.setPinnedDestinations": (intent) =>
      ctx.store.setState({
        pinnedDestinations: normalizePinnedDestinations(intent.destinations),
      }),
    "ade.setReviewRailOpen": (intent) =>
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
      }),
  };
}
