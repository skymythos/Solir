import { attachThreadLinks } from "./threadLinks";
// White-listed Native Canvas Bootstrap Layer (INV-01, INV-02, INV-03)
import {
  classifyViewportWidth,
  type Capabilities,
  type NativeComponentRegistry,
} from "@solir/native-spec";
import {
  createObjectGraph,
  protectedFile,
  type StaveObjectGraph,
  type StaveState,
} from "@solir/stave";
import { createDevNativeModules } from "@solir/dev-host-modules";
import { createWebViewDomHelpers } from "./webviewDomHelpers";
import {
  createTauriNativeModules,
  isTauriDesktopHost,
  hasTauriGlass,
  getWindowClose,
} from "./tauriNativeModules";
import { attachTauriHostSurface } from "./tauriHostSurface";
import { attachTauriTitlebarZoom } from "./tauriTitlebarZoom";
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
    supportsNativeLiquidGlass: hasTauriGlass(),
    supportsLocalPty: isDesktopHost,
    supportsFilePicker: isDesktopHost,
    supportsP2PDirect: isDesktopHost,
    supportsSystemKeychain: isDesktopHost,
    prefersReducedTransparency: matchMediaQuery("(prefers-reduced-transparency: reduce)"),
    prefersReducedMotion: matchMediaQuery("(prefers-reduced-motion: reduce)"),
    viewportClass: classifyViewportWidth(width),
  };
}

function createHostNativeModules() {
  const dom = createWebViewDomHelpers();
  const native = createTauriNativeModules(dom) ?? createDevNativeModules(dom);
  if (!native) throw new Error("Solir canvas requires a native host");
  return native;
}

function hasUnsavedFiles(state: StaveState) {
  for (const view of [state, ...state.backgroundViews.values()]) {
    if (view.workspaceTabs.some((tab) => protectedFile(view, tab.id))) return true;
  }
  return false;
}

export function bootstrapCanvasGraph(secondary = false): {
  ready: Promise<void>;
  graph: StaveObjectGraph;
  registry: NativeComponentRegistry;
  cleanup: () => void;
} {
  const capabilities = detectCanvasCapabilities();
  const registry = createHostComponentRegistry();
  let windowId: string | null = "main";
  if (secondary) windowId = null;
  const graph = createObjectGraph({
    windowId,
    windowVisible: () => document.visibilityState === "visible",
    native: createHostNativeModules(),
    capabilities,
  });
  const detachBridge = attachNativeComponentBridge(graph, registry);
  const detachTauriSurface = !secondary && attachTauriHostSurface(graph);
  const isOverlay =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("overlay") === "1";
  const detachTitlebarZoom = !isOverlay && attachTauriTitlebarZoom();

  const ready = graph.dispatcher.dispatch({ kind: "session.bootstrap" });

  const onRuntimeReady = () => {
    void graph.dispatcher.dispatch({ kind: "session.bootstrap" });
  };
  window.addEventListener("solir:runtime-ready", onRuntimeReady);
  const disconnectLinks = !secondary && attachThreadLinks(graph, ready);
  const onResize = () => {
    const nextClass = classifyViewportWidth(window.innerWidth);
    if (nextClass !== graph.getState().capabilities.viewportClass) {
      void graph.dispatcher.dispatch({ kind: "ui.setViewportClass", viewportClass: nextClass });
    }
  };

  const close = getWindowClose();
  let lastDirty: boolean | undefined;
  const syncDirty = () => {
    const dirty = hasUnsavedFiles(graph.getState());
    if (dirty === lastDirty) return;
    lastDirty = dirty;
    close?.reportUnsavedFiles(dirty);
  };
  const unsubscribe = close && graph.subscribe(syncDirty);
  if (close) syncDirty();
  const onUnload = (event: BeforeUnloadEvent) => {
    if (!hasUnsavedFiles(graph.getState())) return;
    event.preventDefault();
    event.returnValue = false;
  };
  if (!close) window.addEventListener("beforeunload", onUnload);
  window.addEventListener("resize", onResize, { passive: true });

  let disposed = false;
  return {
    ready,
    graph,
    registry,
    cleanup: () => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("solir:runtime-ready", onRuntimeReady);
      for (const release of [
        unsubscribe,
        disconnectLinks,
        detachTitlebarZoom,
        detachTauriSurface,
        detachBridge,
        graph.dispose,
      ]) {
        if (release) releaseCanvasBinding(release);
      }
    },
  };
}

function releaseCanvasBinding(release: () => void) {
  try {
    release();
  } catch (error) {
    console.error("Unable to release canvas binding", error);
  }
}
