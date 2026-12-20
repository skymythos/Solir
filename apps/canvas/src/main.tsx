import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { WorkspaceTabDescriptor, StaveObjectGraph } from "@solir/stave";
import { WindowCloseDialog, MiniOverlayApp, SolirWorkspace, StaveProvider } from "@solir/ui-react";
import { DetachedTabView } from "./DetachedTabView";
import { bootstrapCanvasGraph } from "./bootstrap/createCanvasGraph";
import { bindDetachedTarget } from "./bootstrap/bindDetachedTarget";
import { getWindowClose } from "./bootstrap/tauriNativeModules";
import "./index.css";

export function resolveSurfaceView(search: string, target?: WorkspaceTabDescriptor): ReactNode {
  const params = new URLSearchParams(search);
  if (params.get("overlay") === "1") return <MiniOverlayApp />;
  if (params.get("detached") !== "1") return <SolirWorkspace />;
  if (!target) return null;
  return <DetachedTabView tab={target} />;
}

async function activateBrowser(graph: StaveObjectGraph, tab?: WorkspaceTabDescriptor) {
  if (tab?.kind === "browser" && tab.targetId) {
    await graph.dispatcher.dispatch({ kind: "browser.activateTab", tabId: tab.targetId });
    if (graph.getState().activeBrowserTabId !== tab.targetId) {
      await graph.desktop.restoreTab?.(tab.id);
      return false;
    }
  }
  return true;
}

async function mountCanvas(rootEl: HTMLElement) {
  const search = window.location.search;
  const params = new URLSearchParams(search);
  const detached = params.get("detached") === "1";
  const { graph, registry, ready } = bootstrapCanvasGraph(
    detached || params.get("overlay") === "1"
  );
  let tab: WorkspaceTabDescriptor | undefined;
  if (detached) {
    const { detachedTarget, detachedBound } = graph.desktop;
    if (!detachedTarget || !detachedBound) return;
    tab = await ready
      .then(async () => bindDetachedTarget(graph, await detachedTarget()))
      .catch(() => undefined);
    if (!(await detachedBound(Boolean(tab))) || !tab) return;
  }
  if (!(await activateBrowser(graph, tab))) return;
  const root = createRoot(rootEl);
  const render = (dialog?: ReactNode) =>
    root.render(
      <StrictMode>
        <StaveProvider graph={graph} registry={registry}>
          {resolveSurfaceView(search, tab)}
          {dialog}
        </StaveProvider>
      </StrictMode>
    );
  render();
  getWindowClose()?.onCloseRequest((request, reply) => {
    void graph.dispatcher.dispatch({ kind: "browser.setModalVisible", visible: true });
    const finish = (confirmed: boolean) => {
      if (!confirmed)
        void graph.dispatcher.dispatch({ kind: "browser.setModalVisible", visible: false });
      render();
      reply(confirmed);
    };
    render(<WindowCloseDialog pending={request} finish={finish} />);
  });
}

const rootEl = document.getElementById("root");
if (rootEl) void mountCanvas(rootEl);
