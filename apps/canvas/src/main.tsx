import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MiniOverlayApp, SolirWorkspace, StaveProvider } from "@solir/ui-react";
import { DetachedTabView } from "./DetachedTabView";
import { bootstrapCanvasGraph } from "./bootstrap/createCanvasGraph";
import "./index.css";

export function resolveSurfaceView(search: string = window.location.search): ReactNode {
  const params = new URLSearchParams(search);
  if (params.get("overlay") === "1") return <MiniOverlayApp />;
  const detachedTabId = params.get("detachedTabId")?.trim();
  if (detachedTabId) {
    const detachedKind = params.get("detachedKind")?.trim() || "diff";
    return <DetachedTabView tabId={detachedTabId} kind={detachedKind} />;
  }
  return <SolirWorkspace />;
}

const rootEl = document.getElementById("root");
if (rootEl) {
  const { graph, registry } = bootstrapCanvasGraph();
  createRoot(rootEl).render(
    <StrictMode>
      <StaveProvider graph={graph} registry={registry}>
        {resolveSurfaceView()}
      </StaveProvider>
    </StrictMode>
  );
}
