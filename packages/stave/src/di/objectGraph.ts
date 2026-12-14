import { SyncDeltaOp, type EventEnvelope, type StreamBlock, type SyncDelta } from "@solir/protocol";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import type { I18nInstance } from "@solir/i18n";
import { HandleLRUCache } from "../cache/lru";
import type { A2uiSurfaceViewState } from "../a2ui/types";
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
import { createConnectorHandlers } from "../controllers/connectorController";
import { createDelightHandlers } from "../controllers/delightController";
import { createExtensibilityHandlers } from "../controllers/extensibilityController";
import { createMaasHandlers } from "../controllers/maasController";
import { createOrchestrationHandlers } from "../controllers/orchestrationController";
import { createPortalHandlers, UserInputPromptHub } from "../controllers/portalController";
import { refreshProjectWorkspace } from "../controllers/projectHelpers";
import { PtyChunkHub, type PtyBinaryBridge } from "../controllers/ptyChunkHub";
import { createPtyController } from "../controllers/ptyController";
import { createRemoteSshHandlers } from "../controllers/remoteSshController";
import { createSandboxHandlers } from "../controllers/sandboxController";
import { createSandboxProfileHandlers } from "../controllers/sandboxProfileHandlers";
import { createSecretsHandlers } from "../controllers/secretsController";
import { createSessionHandlers } from "../controllers/sessionController";
import { SyncCoordinator } from "../controllers/syncController";
import type { ControllerContext } from "../controllers/types";
import { createToolsHandlers } from "../controllers/toolsController";
import { createUIHandlers } from "../controllers/uiController";
import { createWorkspaceTabHandlers } from "../controllers/workspaceTabsController";
import { createWorkspaceCatalogHandlers } from "../controllers/workspaceCatalogController";
import { createWorkspaceOpsHandlers } from "../controllers/workspaceOpsController";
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
  createStaveStore,
  type StaveState,
  type StaveStoreApi,
} from "../state/store";
import { hydrateStoragePreferences, seedInitialBlocks } from "./objectGraphInit";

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

function buildObjectGraphRegistry(
  ctx: ControllerContext,
  clearToastTimer: () => void,
  extra: {
    readonly chatHandlers: ReturnType<typeof createChatHandlers>;
    readonly portalHandlers: ReturnType<typeof createPortalHandlers>;
    readonly ptyHandlers: Partial<ParsedIntentRegistry>;
    readonly browserHandlers: Partial<ParsedIntentRegistry>;
  }
): ParsedIntentRegistry {
  return {
    ...createSessionHandlers(ctx),
    ...extra.chatHandlers,
    ...extra.portalHandlers,
    ...createComposerHandlers(ctx),
    ...createMaasHandlers(ctx),
    ...createUIHandlers(ctx, clearToastTimer),
    ...createApprovalHandlers(ctx),
    ...createSandboxHandlers(ctx),
    ...createSandboxProfileHandlers(ctx),
    ...createSecretsHandlers(ctx),
    ...createToolsHandlers(ctx),
    ...createWorkspaceTabHandlers(ctx),
    ...createWorkspaceCatalogHandlers(ctx),
    ...createWorkspaceOpsHandlers(ctx),
    ...createWorktreeHandlers(ctx),
    ...createA2uiHandlers(ctx),
    ...createConnectorHandlers(ctx),
    ...createOrchestrationHandlers(ctx, extra.chatHandlers),
    ...createExtensibilityHandlers(ctx),
    ...createRemoteSshHandlers(ctx),
    ...createDelightHandlers(ctx, extra.chatHandlers),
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
  const userInputHub = new UserInputPromptHub();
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
    onUserInputRequest: (prompt, respond) => userInputHub.register(store, prompt, respond),
  });
  clefRef = clef;
  sync.attachClef(clef);

  seedInitialBlocks(store, a2uiHub, deps.seedBlocks, readA2uiBlob);
  const i18n = hydrateStoragePreferences(store, deps.native);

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
    portalHandlers: createPortalHandlers(ctx, userInputHub),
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
      userInputHub.dispose();
      clef.dispose();
      clearToastTimer();
      scheduler.disposeAll();
      cache.clear();
    },
  };
}
