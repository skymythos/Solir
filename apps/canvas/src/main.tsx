import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MiniOverlayApp, SolirWorkspace, StaveProvider } from "@solir/ui-react";
import { bootstrapCanvasGraph } from "./bootstrap/createCanvasGraph";
import "./index.css";

const { graph, registry } = bootstrapCanvasGraph();

function resolveSurfaceView(): ReactNode {
  const params = new URLSearchParams(window.location.search);
  if (params.get("overlay") === "1") return <MiniOverlayApp />;
  return <SolirWorkspace />;
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <StaveProvider graph={graph} registry={registry}>
        {resolveSurfaceView()}
      </StaveProvider>
    </StrictMode>
  );
}
