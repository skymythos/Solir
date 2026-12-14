import type { BrowserSlotBridge } from "./browserSlotParsers";
import type { ControllerContext } from "./types";

export async function toggleBrowserTabDevTools(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null,
  explicitTabId?: string
): Promise<void> {
  const state = ctx.store.getState();
  const tabId = explicitTabId ?? state.activeBrowserTabId;
  if (!tabId) return;
  const targetTab = state.browserTabs.find((tab) => tab.tabId === tabId);
  if (targetTab && targetTab.mode !== "user") return;
  const bridge = getBridge();
  if (!bridge) return;
  if (typeof bridge.toggleDevTools === "function") {
    await Promise.resolve(bridge.toggleDevTools(tabId)).catch(() => null);
    return;
  }
  await bridge.invoke({ op: "toggleDevTools", tabId }).catch(() => null);
}
