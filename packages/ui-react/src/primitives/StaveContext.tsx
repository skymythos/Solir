// White-listed Stave React binding primitive (INV-02, INV-06, INV-07)
// Uses React 19 useSyncExternalStore for atomic block-level subscriptions with zero useEffect.
import {
  createContext,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { I18nextProvider } from "react-i18next";
import type { NativeComponentRegistry } from "@solir/native-spec";
import type { StreamBlock } from "@solir/protocol";
import type {
  A2uiSurfaceViewState,
  IntentDispatcher,
  StaveObjectGraph,
  StaveState,
} from "@solir/stave";
import type { Source } from "./ideContext";
import { NativeRegistryProvider } from "./NativeComponentRegistry";

class EditorBinding {
  current: Source | null = null;
  bind(source: Source) {
    this.current = source;
    return () => {
      if (this.current === source) this.current = null;
    };
  }
}
const EditorContext = createContext<EditorBinding | null>(null);
export function useActiveEditor() {
  return useContext(EditorContext);
}
const StaveContext = createContext<StaveObjectGraph | null>(null);

export function StaveProvider({
  graph,
  registry,
  children,
}: {
  graph: StaveObjectGraph;
  registry?: NativeComponentRegistry;
  children: ReactNode;
}) {
  const [editor] = useState(() => new EditorBinding());
  return (
    <StaveContext.Provider value={graph}>
      <I18nextProvider i18n={graph.i18n}>
        <EditorContext.Provider value={editor}>
          <NativeRegistryProvider registry={registry}>{children}</NativeRegistryProvider>
        </EditorContext.Provider>
      </I18nextProvider>
    </StaveContext.Provider>
  );
}

export function useOptionalStaveGraph(): StaveObjectGraph | null {
  return useContext(StaveContext);
}

export function useStaveGraph(): StaveObjectGraph {
  const graph = useContext(StaveContext);
  if (!graph) {
    throw new Error("INV-02 violation: StaveProvider is missing from React tree.");
  }
  return graph;
}

export function useDispatch(): IntentDispatcher["dispatch"] {
  return useStaveGraph().dispatcher.dispatch;
}

function noopUnsubscribe(): void {}

function noopSubscribe(_listener: () => void): () => void {
  return noopUnsubscribe;
}

export function useOptionalSlice<T>(selector: (state: StaveState) => T, fallback: T): T {
  const graph = useContext(StaveContext);
  const subscribe = graph?.subscribe ?? noopSubscribe;
  const read = (): T => {
    if (!graph) return fallback;
    return selector(graph.getState());
  };
  return useSyncExternalStore(subscribe, read, read);
}

export function useSlice<T>(selector: (state: StaveState) => T): T {
  const graph = useStaveGraph();
  return useSyncExternalStore(
    graph.subscribe,
    () => selector(graph.getState()),
    () => selector(graph.getState())
  );
}

export function useComposerSelection() {
  return {
    activeSessionId: useSlice((s) => s.activeSessionId),
    selectedCli: useSlice((s) => s.selectedCli),
    selectedModel: useSlice((s) => s.selectedModel),
    selectedEffort: useSlice((s) => s.selectedEffort),
  };
}

/**
 * INV-07 Atomic Block Subscription:
 * Subscribing to one blockId guarantees that streaming tokens on block B
 * cause 0 re-renders on historical block A.
 */
export function useBlock(blockId: string): StreamBlock | undefined {
  const graph = useStaveGraph();
  return useSyncExternalStore(
    graph.subscribe,
    () => graph.getState().blocksById[blockId],
    () => graph.getState().blocksById[blockId]
  );
}

export function useA2uiSurface(blockId: string): A2uiSurfaceViewState | undefined {
  const graph = useStaveGraph();
  const subscribe = useCallback(
    (listener: () => void) => graph.subscribeA2uiSurface(blockId, listener),
    [graph, blockId]
  );
  return useSyncExternalStore(
    subscribe,
    () => graph.getA2uiSurfaceSnapshot(blockId),
    () => graph.getA2uiSurfaceSnapshot(blockId)
  );
}
