import type { BrowserControl } from "@solir/native-spec";
import { managedBrowser } from "../types/browserPage";
import { parseBrowserProfile, BROWSER_PROBLEMS } from "../types/browserProfile";
import { isBoundResource } from "../state/resourceTabs";
import type { ControllerContext } from "./types";

function active(ctx: ControllerContext, id: unknown) {
  const state = ctx.store.getState();
  if (
    typeof id !== "string" ||
    state.activeBrowserTabId !== id ||
    !isBoundResource(state, "browser", id)
  )
    return false;
  return managedBrowser(state.browserTabs.find((t) => t.tabId === id));
}

export async function manageBrowser(
  ctx: ControllerContext,
  tabId: string,
  command: BrowserControl
) {
  const bridge = ctx.native.desktop.browser;
  if (!bridge || !active(ctx, tabId)) return;
  ctx.store.setState({ browserProfileProblem: undefined });
  const result = await bridge.invoke({ op: "manage", command, tabId }).catch(() => null);
  if (!active(ctx, tabId)) return;
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true) {
    ctx.store.setState({ browserProfileProblem: "unavailable" });
  }
}
export function applyManagement(ctx: ControllerContext, raw: Record<string, unknown>) {
  if (raw.type !== "browserProblem" && raw.type !== "browserProfile") return false;
  if (!active(ctx, raw.tabId)) return true;
  if (raw.type === "browserProblem") {
    const problem = BROWSER_PROBLEMS.find((item) => item === raw.problem) ?? "unavailable";
    ctx.store.setState({ browserProfileProblem: problem });
    return true;
  }
  const profile = parseBrowserProfile(raw);
  if (!profile) {
    ctx.store.setState({ browserProfileProblem: "unavailable" });
    return true;
  }
  const previous = ctx.store.getState().browserProfile;
  if (!previous || profile.revision > previous.revision)
    ctx.store.setState({ browserProfile: profile });
  return true;
}
