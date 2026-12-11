import type {
  HostShellProjection,
  NativeComponentId,
  NativeComponentRegistry,
  NativeI18nSyncPacket,
} from "@solir/native-spec";
import {
  buildNativeI18nSyncPacket,
  NATIVE_I18N_BUNDLED_SEQ,
  NATIVE_I18N_REVISION,
} from "@solir/i18n";
import { parseExternalAppIntent, type StaveObjectGraph, type StaveState } from "@solir/stave";
import {
  parseCachedHostI18nMeta,
  parseRegisteredComponentIds,
  type ParsedHostI18nMeta,
} from "./bridgeParsers";
import { getElectronBridge } from "./electronNativeModules";
import { buildHostProjection } from "./hostProjection";
import { hasProjectionRelevantChange } from "./projectionDirtyCheck";
import { syncTauriNativeI18n } from "./tauriNativeModules";

interface WebKitBridgeHandler {
  postMessage: (msg: unknown) => void;
}

const ELECTRON_PROJECTION_COALESCE_MS = 16;

function postToNativeComponentBridge(message: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  const win = window as unknown as Record<string, unknown>;
  const wk = win.webkit as
    | {
        messageHandlers?: {
          solirBridge?: WebKitBridgeHandler;
        };
      }
    | undefined;
  if (wk?.messageHandlers?.solirBridge) {
    const handler = wk.messageHandlers.solirBridge;
    Reflect.apply(handler.postMessage, handler, [{ channel: "component", payload: message }]);
    return;
  }
  const androidBridge = win.solirComponentBridge as
    | { postMessage?: (json: string) => void }
    | undefined;
  if (androidBridge && typeof androidBridge.postMessage === "function") {
    Reflect.apply(androidBridge.postMessage, androidBridge, [JSON.stringify(message)]);
  }
}

function ensureElectronNativeChromeComponents(): void {
  if (typeof window === "undefined") return;
  const bridge = getElectronBridge();
  if (!bridge || bridge.hasNativeChrome !== true) return;
  const win = window as unknown as Record<string, unknown>;
  if (!Array.isArray(win.solirRegisteredComponents) || win.solirRegisteredComponents.length === 0) {
    win.solirRegisteredComponents = ["solir.sidebar", "solir.toolbar", "solir.composer"];
  }
}

function readRegisteredComponentIds(): Set<NativeComponentId> {
  if (typeof window === "undefined") return new Set<NativeComponentId>();
  ensureElectronNativeChromeComponents();
  return parseRegisteredComponentIds(
    (window as unknown as Record<string, unknown>).solirRegisteredComponents
  );
}

function readCachedHostI18nMeta(): ParsedHostI18nMeta | null {
  if (typeof window === "undefined") return null;
  return parseCachedHostI18nMeta((window as unknown as Record<string, unknown>).solirCachedI18n);
}

function hasElectronNativeComponentBridge(): boolean {
  const bridge = getElectronBridge();
  return (
    bridge !== null &&
    bridge.hasNativeChrome === true &&
    typeof bridge.component?.updateProjection === "function"
  );
}

function noop(): void {}

function flushElectronProjection(json: string): void {
  const bridge = getElectronBridge();
  if (!bridge?.component) return;
  void bridge.component.updateProjection(json).catch(() => null);
}

function createCoalescedElectronPusher(): {
  readonly push: (json: string) => void;
  readonly cancel: () => void;
} {
  let pendingJson: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sentInitial = false;

  return {
    push(json: string) {
      if (!sentInitial) {
        sentInitial = true;
        flushElectronProjection(json);
        return;
      }
      pendingJson = json;
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        const next = pendingJson;
        pendingJson = null;
        if (next !== null) flushElectronProjection(next);
      }, ELECTRON_PROJECTION_COALESCE_MS);
    },
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pendingJson = null;
    },
  };
}

function dispatchExternalIntentSafely(graph: StaveObjectGraph, raw: unknown): void {
  try {
    void graph.dispatcher.dispatch(parseExternalAppIntent(raw));
  } catch {
    return;
  }
}

export function createHostComponentRegistry(): NativeComponentRegistry {
  const registeredIds = readRegisteredComponentIds();
  return {
    registeredIds,
    has: (id) => registeredIds.has(id),
    mountInline: (slotId, componentId, rect, props) => {
      postToNativeComponentBridge({
        op: "slot.mount",
        slotId,
        componentId,
        rect,
        props: props ?? {},
      });
    },
    updateInline: (slotId, rect, props) => {
      postToNativeComponentBridge({ op: "slot.update", slotId, rect, props: props ?? {} });
    },
    unmountInline: (slotId) => {
      postToNativeComponentBridge({ op: "slot.unmount", slotId });
    },
    syncHostProjection: (projection: HostShellProjection) => {
      const bridge = getElectronBridge();
      if (
        bridge?.hasNativeChrome === true &&
        typeof bridge.component?.updateProjection === "function"
      ) {
        void bridge.component.updateProjection(JSON.stringify(projection)).catch(() => null);
        return;
      }
      postToNativeComponentBridge({ op: "projection.sync", projection });
    },
    syncNativeI18n: (packet: NativeI18nSyncPacket) => {
      postToNativeComponentBridge(packet as unknown as Record<string, unknown>);
      syncTauriNativeI18n(packet as unknown as Record<string, unknown>);
    },
  };
}

export function attachNativeComponentBridge(
  graph: StaveObjectGraph,
  registry: NativeComponentRegistry
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const win = window as unknown as Record<string, unknown>;
  win.solirDispatchIntent = (raw: unknown) =>
    graph.dispatcher.dispatch(parseExternalAppIntent(raw));

  const electronBridge = getElectronBridge();
  const useElectronChrome = hasElectronNativeComponentBridge();
  const electronPusher = createCoalescedElectronPusher();
  let detachElectronIntent: () => void = noop;
  if (useElectronChrome && typeof electronBridge?.component?.onIntent === "function") {
    detachElectronIntent = electronBridge.component.onIntent((rawIntent) => {
      dispatchExternalIntentSafely(graph, rawIntent);
    });
  }

  const hostMeta = readCachedHostI18nMeta();
  let lastState: StaveState | null = null;
  let lastProjJson = "";
  let lastI18nKey = "";

  const pushI18nIfChanged = (state: StaveState) => {
    const key = `${state.resolvedLocale}:${state.localePrefSeq}:${NATIVE_I18N_REVISION}`;
    if (key === lastI18nKey) return;
    lastI18nKey = key;
    document.documentElement.lang = state.resolvedLocale;

    const alreadySyncedOnBoot =
      state.localePrefSeq === 0 &&
      hostMeta !== null &&
      hostMeta.locale === state.resolvedLocale &&
      hostMeta.revision === NATIVE_I18N_REVISION;
    if (alreadySyncedOnBoot) return;

    const includeStrings = hostMeta !== null && hostMeta.revision !== NATIVE_I18N_REVISION;
    const packet = buildNativeI18nSyncPacket({
      locale: state.resolvedLocale,
      preference: state.localePreference,
      prefSeq: state.localePrefSeq,
      otaEpoch: hostMeta?.otaEpoch ?? 1,
      manifestSeq: NATIVE_I18N_BUNDLED_SEQ,
      includeStrings,
    });
    registry.syncNativeI18n?.(packet);
  };

  const pushIfChanged = () => {
    const state = graph.getState();
    pushI18nIfChanged(state);
    if (registry.registeredIds.size === 0) return;
    if (!hasProjectionRelevantChange(lastState, state)) return;
    lastState = state;
    const projection = buildHostProjection(state);
    const serialized = JSON.stringify(projection);
    if (serialized === lastProjJson) return;
    lastProjJson = serialized;
    if (useElectronChrome) {
      electronPusher.push(serialized);
      return;
    }
    registry.syncHostProjection(projection);
  };

  pushIfChanged();
  const unsubscribe = graph.subscribe(pushIfChanged);
  return () => {
    unsubscribe();
    electronPusher.cancel();
    detachElectronIntent();
    delete win.solirDispatchIntent;
  };
}
