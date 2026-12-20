import {
  classifyViewportWidth,
  type Capabilities,
  type NativeComponentRegistry,
} from "@solir/native-spec";
import { createObjectGraph, type StaveObjectGraph } from "@solir/stave";
import { createHostNativeModules, isTauriDesktopHost } from "./tauriNativeModules";
import { attachNativeComponentBridge, createHostComponentRegistry } from "./nativeComponentBridge";

function matchMediaQuery(query: string): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(query).matches
  );
}

function readViewportWidth(): number {
  if (typeof window === "undefined") return 1440;
  return window.innerWidth;
}

function detectCanvasCapabilities(): Capabilities {
  const width = readViewportWidth();
  const isDesktopHost = isTauriDesktopHost();

  return {
    supportsNativeLiquidGlass: isDesktopHost,
    supportsLocalPty: isDesktopHost,
    supportsFilePicker: isDesktopHost,
    supportsP2PDirect: isDesktopHost,
    supportsSystemKeychain: true,
    prefersReducedTransparency: matchMediaQuery("(prefers-reduced-transparency: reduce)"),
    prefersReducedMotion: matchMediaQuery("(prefers-reduced-motion: reduce)"),
    viewportClass: classifyViewportWidth(width),
  };
}

interface DesktopHostBridgeHandle {
  readonly pty?: Parameters<typeof createObjectGraph>[0]["ptyBridge"];
  readonly browser?: Parameters<typeof createObjectGraph>[0]["browserBridge"];
}

function getDesktopHostBridge(): DesktopHostBridgeHandle | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { readonly solirDesktopBridge?: DesktopHostBridgeHandle })
    .solirDesktopBridge;
}

export function bootstrapCanvasGraph(): {
  graph: StaveObjectGraph;
  registry: NativeComponentRegistry;
  cleanup: () => void;
} {
  const capabilities = detectCanvasCapabilities();
  const registry = createHostComponentRegistry();
  const desktopBridge = getDesktopHostBridge();
  const graph = createObjectGraph({
    native: createHostNativeModules(),
    capabilities,
    ptyBridge: desktopBridge?.pty,
    browserBridge: desktopBridge?.browser,
  });
  const detachBridge = attachNativeComponentBridge(graph, registry);

  if (capabilities.viewportClass !== "wide") {
    void graph.dispatcher.dispatch({ kind: "ui.toggleWorkbench" });
  }
  void graph.dispatcher.dispatch({ kind: "session.bootstrap" }).catch(() => null);

  const onResize = () => {
    const nextClass = classifyViewportWidth(window.innerWidth);
    if (nextClass !== graph.getState().capabilities.viewportClass) {
      void graph.dispatcher.dispatch({ kind: "ui.setViewportClass", viewportClass: nextClass });
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      void graph.dispatcher.dispatch({
        kind: "ui.setSpotlight",
        open: !graph.getState().spotlightOpen,
      });
    }
  };

  window.addEventListener("resize", onResize, { passive: true });
  window.addEventListener("keydown", onKeyDown);

  return {
    graph,
    registry,
    cleanup: () => {
      detachBridge();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKeyDown);
      graph.dispose();
    },
  };
}
