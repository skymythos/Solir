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
import { buildHostProjection } from "./hostProjection";
import { hasProjectionRelevantChange } from "./projectionDirtyCheck";
import { syncTauriNativeI18n } from "./tauriNativeModules";

interface WebKitBridgeHandler {
  postMessage: (msg: unknown) => void;
}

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

function readRegisteredComponentIds(): Set<NativeComponentId> {
  if (typeof window === "undefined") return new Set<NativeComponentId>();
  return parseRegisteredComponentIds(
    (window as unknown as Record<string, unknown>).solirRegisteredComponents
  );
}

function readCachedHostI18nMeta(): ParsedHostI18nMeta | null {
  if (typeof window === "undefined") return null;
  return parseCachedHostI18nMeta((window as unknown as Record<string, unknown>).solirCachedI18n);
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
    registry.syncHostProjection(projection);
  };

  pushIfChanged();
  const unsubscribe = graph.subscribe(pushIfChanged);
  return () => {
    unsubscribe();
    delete win.solirDispatchIntent;
  };
}
