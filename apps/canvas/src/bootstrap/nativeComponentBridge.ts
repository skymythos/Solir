import type { NativeComponentId, NativeComponentRegistry } from "@solir/native-spec";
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

const bridgeOp = { slotSet: "slot.set", projectionSync: "projection.sync" } as const;

interface WebKitBridgeHandler {
  postMessage: (msg: unknown) => void;
}

function postToNativeComponentBridge(message: object): void {
  if (typeof window === "undefined") return;
  const win = window as unknown as Record<string, unknown>;
  const wk = win.webkit as
    | {
        messageHandlers?: {
          solirBridge?: WebKitBridgeHandler;
          solirComponentBridge?: WebKitBridgeHandler;
        };
      }
    | undefined;
  if (wk?.messageHandlers?.solirBridge) {
    const handler = wk.messageHandlers.solirBridge;
    Reflect.apply(handler.postMessage, handler, [{ channel: "component", payload: message }]);
    return;
  }
  if (wk?.messageHandlers?.solirComponentBridge) {
    const handler = wk.messageHandlers.solirComponentBridge;
    Reflect.apply(handler.postMessage, handler, [message]);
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
    setSlot: (id, rect) => postToNativeComponentBridge({ op: bridgeOp.slotSet, id, rect }),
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
    postToNativeComponentBridge(packet);
    syncTauriNativeI18n(packet);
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
    postToNativeComponentBridge({ op: bridgeOp.projectionSync, projection });
  };

  pushIfChanged();
  const unsubscribe = graph.subscribe(pushIfChanged);
  return () => {
    unsubscribe();
    delete win.solirDispatchIntent;
  };
}
