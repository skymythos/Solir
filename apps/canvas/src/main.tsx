import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { StaveObjectGraph } from "@solir/stave";
import {
  DesktopUpdateProvider,
  WindowCloseDialog,
  MiniOverlayApp,
  SolirWorkspace,
  StaveProvider,
} from "@solir/ui-react";
import { DetachedTabView } from "./DetachedTabView";
import { bootstrapCanvasGraph } from "./bootstrap/createCanvasGraph";
import { bindDetachedTarget, type BoundWindow } from "./bootstrap/bindDetachedTarget";
import { getWindowClose } from "./bootstrap/tauriNativeModules";
import { desktopUpdateHost } from "./bootstrap/desktopUpdate";
import "./index.css";

export function resolveSurfaceView(search: string, target?: BoundWindow): ReactNode {
  const params = new URLSearchParams(search);
  if (params.get("overlay") === "1") return <MiniOverlayApp />;
  if (params.get("detached") !== "1") return <SolirWorkspace />;
  if (!target) return null;
  if (!("order" in target)) return <SolirWorkspace />;
  return <DetachedTabView tab={target} />;
}

async function activateBrowser(graph: StaveObjectGraph, tab?: BoundWindow) {
  if (tab?.kind === "browser" && tab.targetId) {
    await graph.dispatcher.dispatch({ kind: "browser.activateTab", tabId: tab.targetId });
    if (graph.getState().activeBrowserTabId !== tab.targetId) {
      await graph.desktop.restoreTab?.(tab.id);
      return false;
    }
  }
  return true;
}

export async function mountCanvas(rootEl: HTMLElement) {
  const search = window.location.search;
  const params = new URLSearchParams(search);
  const detached = params.get("detached") === "1";
  const canvas = bootstrapCanvasGraph(detached || params.get("overlay") === "1");
  let active = true;
  let unmount: (() => void) | undefined;
  const close = () => {
    if (!active) return;
    active = false;
    window.removeEventListener("pagehide", close);
    try {
      unmount?.();
    } finally {
      canvas.cleanup();
    }
  };
  window.addEventListener("pagehide", close, { once: true });
  try {
    let tab: BoundWindow | undefined;
    if (detached) tab = await openDetached(canvas, () => active);
    if (detached && !tab) return;
    if (active) unmount = renderCanvas(rootEl, canvas, search, tab);
  } finally {
    if (!unmount) close();
  }
}

type Canvas = ReturnType<typeof bootstrapCanvasGraph>;

async function openDetached({ graph, ready }: Canvas, active: () => boolean) {
  const { detachedTarget, detachedBound } = graph.desktop;
  if (!detachedTarget || !detachedBound) return;
  const tab = await ready
    .then(async () => {
      if (!active()) return;
      const target = await detachedTarget();
      if (active()) return bindDetachedTarget(graph, target);
      return undefined;
    })
    .catch(() => undefined);
  if (!active() || !(await detachedBound(Boolean(tab))) || !tab) return;
  if (active() && (await activateBrowser(graph, tab))) return tab;
  return undefined;
}

function renderCanvas(
  rootEl: HTMLElement,
  { graph, registry }: Canvas,
  search: string,
  tab?: BoundWindow
) {
  if (!graph.desktop.appFrame) {
    const policy = rootEl.ownerDocument.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "frame-src 'none'";
    rootEl.ownerDocument.head.append(policy);
  }
  const root = createRoot(rootEl);
  const updates = desktopUpdateHost(search);
  const render = (dialog?: ReactNode) =>
    root.render(
      <StrictMode>
        <StaveProvider graph={graph} registry={registry}>
          <DesktopUpdateProvider value={updates}>
            {resolveSurfaceView(search, tab)}
          </DesktopUpdateProvider>
          {dialog}
        </StaveProvider>
      </StrictMode>
    );
  render();
  const release = getWindowClose()?.onCloseRequest((request, reply) => {
    void graph.dispatcher.dispatch({ kind: "browser.setModalVisible", visible: true });
    const finish = (confirmed: boolean) => {
      if (!confirmed)
        void graph.dispatcher.dispatch({ kind: "browser.setModalVisible", visible: false });
      render();
      reply(confirmed);
    };
    render(<WindowCloseDialog pending={request} finish={finish} />);
  });
  return () => {
    release?.();
    root.unmount();
  };
}

const rootEl = document.getElementById("root");
if (rootEl)
  void mountCanvas(rootEl).catch((error: unknown) =>
    console.error("Unable to mount the canvas", error)
  );
