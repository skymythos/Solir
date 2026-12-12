import { SyncDeltaOp, type EventEnvelope, type StreamBlock, type SyncDelta } from "@solir/protocol";
import { parseThemePreference, type Capabilities, type NativeModules } from "@solir/native-spec";
import {
  createSolirI18n,
  LOCALE_STORAGE_KEY,
  parseLocalePreference,
  resolveLocale,
  type I18nInstance,
} from "@solir/i18n";
import { HandleLRUCache } from "../cache/lru";
import type { A2uiBlobReader, A2uiSurfaceViewState } from "../a2ui/types";
import { ClefClient } from "../clef/client";
import { createA2uiHandlers } from "../controllers/a2uiController";
import { A2uiSurfaceHub } from "../controllers/a2uiSurfaceHub";
import { createApprovalHandlers } from "../controllers/approvalController";
import {
  createBrowserSlotController,
  type BrowserSlotBridge,
} from "../controllers/browserSlotController";
import { createChatHandlers } from "../controllers/chatController";
import { createComposerHandlers } from "../controllers/composerController";
import { createMaasHandlers } from "../controllers/maasController";
import { refreshProjectWorkspace } from "../controllers/projectHelpers";
import { PtyChunkHub, type PtyBinaryBridge } from "../controllers/ptyChunkHub";
import { createPtyController } from "../controllers/ptyController";
import { createSandboxHandlers } from "../controllers/sandboxController";
import { createSecretsHandlers } from "../controllers/secretsController";
import { createSessionHandlers } from "../controllers/sessionController";
import { SyncCoordinator } from "../controllers/syncController";
import type { ControllerContext } from "../controllers/types";
import { createToolsHandlers } from "../controllers/toolsController";
import { createUIHandlers } from "../controllers/uiController";
import { createWorkspaceTabHandlers } from "../controllers/workspaceTabsController";
import { createWorkspaceCatalogHandlers } from "../controllers/workspaceCatalogController";
import { createWorktreeHandlers } from "../controllers/worktreeController";
import {
  createIntentDispatcher,
  parseNonEmptyTrimmed,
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
  readonly ptyBridge?: PtyBinaryBridge | null;
  readonly browserBridge?: BrowserSlotBridge | null;
}

export interface StaveObjectGraph {
  readonly dispatcher: IntentDispatcher;
  readonly clef: ClefClient;
  readonly cache: HandleLRUCache;
  readonly scheduler: StaveScheduler;
  readonly i18n: I18nInstance;
  readonly getState: () => StaveState;
  readonly subscribe: StaveStoreApi["subscribe"];
  readonly subscribePtyChunks: (
    sessionId: string,
    listener: (bytes: Uint8Array) => void
  ) => () => void;
  readonly subscribeA2uiSurface: (blockId: string, listener: () => void) => () => void;
  readonly getA2uiSurfaceSnapshot: (blockId: string) => A2uiSurfaceViewState | undefined;
  readonly applyEnvelope: (env: EventEnvelope) => void;
  readonly dispose: () => void;
}

function seedInitialBlocks(
  store: StaveStoreApi,
  a2uiHub: A2uiSurfaceHub,
  seedBlocks?: Readonly<Record<string, readonly StreamBlock[]>>,
  readBlob?: A2uiBlobReader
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
      a2uiHub.ingestBlock(b, readBlob);
      return b.id;
    });
  }
  store.setState({ blocksById, blockIdsBySession, loadedSessionIds, sessionBlockLruOrder });
}

function buildObjectGraphRegistry(
  ctx: ControllerContext,
  clearToastTimer: () => void,
  extra: {
    readonly chatHandlers: ReturnType<typeof createChatHandlers>;
    readonly ptyHandlers: Partial<ParsedIntentRegistry>;
    readonly browserHandlers: Partial<ParsedIntentRegistry>;
  }
): ParsedIntentRegistry {
  return {
    ...createSessionHandlers(ctx),
    ...extra.chatHandlers,
    ...createComposerHandlers(ctx),
    ...createMaasHandlers(ctx),
    ...createUIHandlers(ctx, clearToastTimer),
    ...createApprovalHandlers(ctx),
    ...createSandboxHandlers(ctx),
    ...createSecretsHandlers(ctx),
    ...createToolsHandlers(ctx),
    ...createWorkspaceTabHandlers(ctx),
    ...createWorkspaceCatalogHandlers(ctx),
    ...createWorktreeHandlers(ctx),
    ...createA2uiHandlers(ctx),
    ...extra.ptyHandlers,
    ...extra.browserHandlers,
  } as ParsedIntentRegistry;
}

function refreshWorkspaceOnTurnDone(
  syncContext: ControllerContext | null,
  store: StaveStoreApi,
  delta: SyncDelta
): void {
  if (!syncContext || delta.op !== SyncDeltaOp.TURN_COMPLETED) return;
  const state = store.getState();
  if (!state.activeProjectId) return;
  const completedSess = state.sessions.find((s) => s.id === delta.sessionId);
  const sameProject = completedSess?.projectId === state.activeProjectId;
  if (sameProject || delta.sessionId === state.activeSessionId) {
    void refreshProjectWorkspace(syncContext, state.activeProjectId, state.activeSessionId);
  }
}

function createAnnotationBatchSender(
  store: StaveStoreApi,
  chatHandlers: ReturnType<typeof createChatHandlers>
): (prompt: string) => Promise<void> {
  let seq = 0;
  return async (prompt: string) => {
    const state = store.getState();
    const sessionId = parseNonEmptyTrimmed(state.activeSessionId);
    const trimmedPrompt = parseNonEmptyTrimmed(prompt);
    const cli = parseNonEmptyTrimmed(state.selectedCli);
    if (!sessionId || !trimmedPrompt || !cli) return;
    seq += 1;
    const idempotencyKey = parseNonEmptyTrimmed(`browser-ann-${Date.now()}-${seq}`);
    if (!idempotencyKey) return;
    await chatHandlers["chat.send"]({
      kind: "chat.send",
      sessionId,
      prompt: trimmedPrompt,
      cli,
      idempotencyKey,
    });
  };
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

  const ptyHub = new PtyChunkHub();
  const a2uiHub = new A2uiSurfaceHub();
  let clefRef: ClefClient | null = null;
  const readA2uiBlob = (sessionId: string, sha256: string) => {
    if (!clefRef) return Promise.reject(new Error("ClefClient unavailable"));
    return clefRef.readBlob(sessionId, sha256);
  };
  const sync = new SyncCoordinator(store, (block) => a2uiHub.ingestBlock(block, readA2uiBlob));
  let syncContext: ControllerContext | null = null;
  const clef = new ClefClient(deps.native, {
    onSyncDelta: (delta) => {
      sync.handleSyncDelta(delta);
      refreshWorkspaceOnTurnDone(syncContext, store, delta);
    },
    onSyncSnapshot: (snap) => sync.handleSyncSnapshot(snap),
    onPtyChunk: (chunk) => ptyHub.push(chunk.id, chunk.bytes),
  });
  clefRef = clef;
  sync.attachClef(clef);

  seedInitialBlocks(store, a2uiHub, deps.seedBlocks, readA2uiBlob);
  const themePreference = parseThemePreference(deps.native.storage.getString("color-scheme"));
  const localePreference = parseLocalePreference(deps.native.storage.getString(LOCALE_STORAGE_KEY));
  const resolvedLocale = resolveLocale(localePreference);
  const i18n = createSolirI18n(resolvedLocale);
  store.setState({ themePreference, localePreference, resolvedLocale });

  const ctx: ControllerContext = {
    store,
    clef,
    sync,
    a2uiHub,
    native: deps.native,
    i18n,
    showToast,
  };
  syncContext = ctx;
  const chatHandlers = createChatHandlers(ctx);
  const ptyController = createPtyController(ctx, ptyHub, deps.ptyBridge);
  const browserController = createBrowserSlotController(
    ctx,
    deps.browserBridge,
    createAnnotationBatchSender(store, chatHandlers)
  );
  const registry = buildObjectGraphRegistry(ctx, clearToastTimer, {
    chatHandlers,
    ptyHandlers: ptyController.handlers,
    browserHandlers: browserController.handlers,
  });

  return {
    dispatcher: createIntentDispatcher(registry, showToast),
    clef,
    cache,
    scheduler,
    i18n,
    getState: () => store.getState(),
    subscribe: store.subscribe,
    subscribePtyChunks: (sessionId, listener) => ptyHub.subscribe(sessionId, listener),
    subscribeA2uiSurface: (blockId, listener) => a2uiHub.subscribe(blockId, listener),
    getA2uiSurfaceSnapshot: (blockId) => a2uiHub.getSnapshot(blockId),
    applyEnvelope: (env) => {
      store.setState((s) => applyCausalEnvelope(s, env));
      if (!env.blockId) return;
      const updated = store.getState().blocksById[env.blockId];
      if (updated && updated.kind === "a2ui") {
        a2uiHub.ingestBlock(updated, readA2uiBlob);
      }
    },
    dispose: () => {
      ptyController.dispose();
      browserController.dispose();
      ptyHub.dispose();
      a2uiHub.dispose();
      clef.dispose();
      clearToastTimer();
      scheduler.disposeAll();
      cache.clear();
    },
  };
}
