import type { EventEnvelope, StreamBlock } from "@solir/protocol";
import { parseThemePreference, type Capabilities, type NativeModules } from "@solir/native-spec";
import {
  createSolirI18n,
  LOCALE_STORAGE_KEY,
  parseLocalePreference,
  resolveLocale,
  type I18nInstance,
} from "@solir/i18n";
import { HandleLRUCache } from "../cache/lru";
import { ClefClient } from "../clef/client";
import { createApprovalHandlers } from "../controllers/approvalController";
import { createChatHandlers } from "../controllers/chatController";
import { createComposerHandlers } from "../controllers/composerController";
import { createMaasHandlers } from "../controllers/maasController";
import { createSandboxHandlers } from "../controllers/sandboxController";
import { createSecretsHandlers } from "../controllers/secretsController";
import { createSessionHandlers } from "../controllers/sessionController";
import { SyncCoordinator } from "../controllers/syncController";
import { createToolsHandlers } from "../controllers/toolsController";
import { createUIHandlers } from "../controllers/uiController";
import {
  createIntentDispatcher,
  type IntentDispatcher,
  type ParsedIntentRegistry,
} from "../intents";
import { StaveScheduler } from "../scheduler";
import {
  applyCausalEnvelope,
  assertInv08StateSafety,
  createStaveStore,
  type StaveState,
  type StaveStoreApi,
} from "../state/store";

export interface ObjectGraphDeps {
  readonly native: NativeModules;
  readonly capabilities: Capabilities;
  readonly seedBlocks?: Readonly<Record<string, readonly StreamBlock[]>>;
}

export interface StaveObjectGraph {
  readonly dispatcher: IntentDispatcher;
  readonly clef: ClefClient;
  readonly cache: HandleLRUCache;
  readonly scheduler: StaveScheduler;
  readonly i18n: I18nInstance;
  readonly getState: () => StaveState;
  readonly subscribe: StaveStoreApi["subscribe"];
  readonly applyEnvelope: (env: EventEnvelope) => void;
  readonly dispose: () => void;
}

function seedInitialBlocks(
  store: StaveStoreApi,
  seedBlocks?: Readonly<Record<string, readonly StreamBlock[]>>
): void {
  if (!seedBlocks) return;
  const blocksById: Record<string, StreamBlock> = {};
  const blockIdsBySession: Record<string, string[]> = {};
  const loadedSessionIds: Record<string, true> = {};
  const sessionBlockLruOrder: string[] = [];
  for (const [sessionId, list] of Object.entries(seedBlocks)) {
    loadedSessionIds[sessionId] = true;
    sessionBlockLruOrder.push(sessionId);
    blockIdsBySession[sessionId] = list.map((b) => {
      assertInv08StateSafety(b);
      blocksById[b.id] = b;
      return b.id;
    });
  }
  store.setState({ blocksById, blockIdsBySession, loadedSessionIds, sessionBlockLruOrder });
}

export function createObjectGraph(deps: ObjectGraphDeps): StaveObjectGraph {
  const store = createStaveStore(deps.capabilities);
  const cache = new HandleLRUCache();
  const scheduler = new StaveScheduler();
  let toastHandle: { cancel(): void } | null = null;

  const clearToastTimer = () => {
    toastHandle?.cancel();
    toastHandle = null;
  };
  const showToast = (message: string) => {
    clearToastTimer();
    store.setState({ toastMessage: message });
    toastHandle = scheduler.schedule(3200, () => store.setState({ toastMessage: null }));
  };

  const sync = new SyncCoordinator(store);
  const clef = new ClefClient(deps.native, {
    onSyncDelta: (delta) => sync.handleSyncDelta(delta),
    onSyncSnapshot: (snap) => sync.handleSyncSnapshot(snap),
  });
  sync.attachClef(clef);

  seedInitialBlocks(store, deps.seedBlocks);
  const themePreference = parseThemePreference(deps.native.storage.getString("color-scheme"));
  const localePreference = parseLocalePreference(deps.native.storage.getString(LOCALE_STORAGE_KEY));
  const resolvedLocale = resolveLocale(localePreference);
  const i18n = createSolirI18n(resolvedLocale);
  store.setState({ themePreference, localePreference, resolvedLocale });

  const ctx = { store, clef, sync, native: deps.native, i18n, showToast };
  const registry: ParsedIntentRegistry = {
    ...createSessionHandlers(ctx),
    ...createChatHandlers(ctx),
    ...createComposerHandlers(ctx),
    ...createMaasHandlers(ctx),
    ...createUIHandlers(ctx, clearToastTimer),
    ...createApprovalHandlers(ctx),
    ...createSandboxHandlers(ctx),
    ...createSecretsHandlers(ctx),
    ...createToolsHandlers(ctx),
  };

  return {
    dispatcher: createIntentDispatcher(registry, showToast),
    clef,
    cache,
    scheduler,
    i18n,
    getState: () => store.getState(),
    subscribe: store.subscribe,
    applyEnvelope: (env) => store.setState((s) => applyCausalEnvelope(s, env)),
    dispose: () => {
      clef.dispose();
      clearToastTimer();
      scheduler.disposeAll();
      cache.clear();
    },
  };
}
