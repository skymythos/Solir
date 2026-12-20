import type { ControllerContext } from "./types";

export async function toggleBrowserTabDevTools(
  ctx: ControllerContext,
  explicitTabId?: string
): Promise<void> {
  const state = ctx.store.getState();
  const tabId = explicitTabId ?? state.activeBrowserTabId;
  if (!tabId) return;
  const targetTab = state.browserTabs.find((tab) => tab.tabId === tabId);
  if (targetTab && targetTab.mode !== "user") return;
  const bridge = ctx.native.desktop.browser;
  if (!bridge) return;
  await bridge.invoke({ op: "toggleDevTools", tabId }).catch(() => null);
}
