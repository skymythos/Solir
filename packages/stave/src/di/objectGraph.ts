import { createToastActions } from "./toast";
import { sideChatBinding } from "./sideChat";
import { SyncDeltaOp, type EventEnvelope, type StreamBlock } from "@solir/protocol";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import type { I18nInstance } from "@solir/i18n";
import type { A2uiSurfaceViewState } from "../a2ui/types";
import { ClefClient } from "../clef/client";
import { createA2uiHandlers } from "../controllers/a2uiController";
import { A2uiSurfaceHub } from "../controllers/a2uiSurfaceHub";
import { createApprovalHandlers } from "../controllers/approvalController";
import { createAnnotationBatchSender } from "../controllers/browserAnnotationSend";
import { createBrowserSlotController } from "../controllers/browserSlotController";
import { projectThreadHandlers } from "./projectThreadActions";
import { coordinationHandlers } from "./coordinationSettings";
import { createChatHandlers } from "../controllers/chatController";
import { createComposerHandlers } from "../controllers/composerController";
import { createConnectorHandlers } from "../controllers/connectorController";
import { createDelightHandlers } from "../controllers/delightController";
import { createExtensibilityHandlers } from "../controllers/extensibilityController";
import { createMaasHandlers } from "../controllers/maasController";
import { createOrchestrationHandlers } from "../controllers/orchestrationController";
import { createPortalHandlers, UserInputPromptHub } from "../controllers/portalController";
import { createWorkspaceRefresh } from "../controllers/projectHelpers";
import { setTerminalExit } from "../state/terminal";
import { PtyChunkHub } from "../controllers/ptyChunkHub";
import { createFileViewerController } from "../controllers/fileViewers";
import { createNavigationController } from "../controllers/codeNavigation";
import { createPtyController } from "../controllers/ptyController";
import { createRemoteSshHandlers } from "../controllers/remoteSshController";
import { createSandboxHandlers } from "../controllers/sandboxController";
import { createSandboxProfileHandlers } from "../controllers/sandboxProfileHandlers";
import { createSecretsHandlers } from "../controllers/secretsController";
import { attachSessionRestoration } from "../controllers/archiveHelpers";
import { createSessionHandlers } from "../controllers/sessionController";
import { SyncCoordinator } from "../controllers/syncController";
import type { ControllerContext } from "../controllers/types";
import { createToolsHandlers } from "../controllers/toolsController";
import { createUIHandlers } from "../controllers/uiController";
import { createWorkspaceTabHandlers } from "../controllers/workspaceTabsController";
import { createWorkspaceCatalogHandlers } from "../controllers/workspaceCatalogController";
import { attachFileRestoration } from "../controllers/workspaceDocuments";
import { createWorkspaceOpsHandlers } from "../controllers/workspaceOpsController";
import { createWorktreeHandlers } from "../controllers/worktreeController";
import {
  createIntentDispatcher,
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
  readonly windowId?: string | null;
  readonly seedBlocks?: Readonly<Record<string, readonly StreamBlock[]>>;
}

export interface StaveObjectGraph {
  readonly desktop: NativeModules["desktop"];
  readonly dispatcher: IntentDispatcher;
  readonly sideChat?: (id: string) => StaveObjectGraph | undefined;
  readonly clef: ClefClient;
  readonly scheduler: StaveScheduler;
  readonly i18n: I18nInstance;
  readonly getState: () => StaveState;
  readonly subscribe: StaveStoreApi["subscribe"];
  readonly clearPtyReplay: (sessionId: string) => void;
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
    readonly documentHandlers: ReturnType<typeof attachDocumentTools>["handlers"];
    readonly ptyHandlers: ReturnType<typeof createPtyController>["handlers"];
    readonly browserHandlers: ReturnType<typeof createBrowserSlotController>["handlers"];
  }
): ParsedIntentRegistry {
  return {
    ...createSessionHandlers(ctx),
    ...projectThreadHandlers(ctx),
    ...coordinationHandlers(ctx),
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
    ...extra.documentHandlers,
    ...extra.ptyHandlers,
    ...extra.browserHandlers,
  };
}

function resolveViewStorage(deps: ObjectGraphDeps) {
  if (deps.windowId === null) return undefined;
  return { windowId: deps.windowId ?? "main", storage: deps.native.storage };
}

function disconnectStore(store: StaveStoreApi) {
  store.setState({
    connected: false,
    isStreaming: false,
    streamingBySession: {},
    stopBySession: {},
    approvalsById: {},
    activeApprovalModalId: null,
    pendingUserInputBySession: {},
    composerReview: null,
  });
}

function receiveEnvelope(
  store: StaveStoreApi,
  a2uiHub: A2uiSurfaceHub,
  env: Parameters<StaveObjectGraph["applyEnvelope"]>[0],
  readA2uiBlob: ClefClient["readBlob"]
) {
  store.setState((s) => applyCausalEnvelope(s, env));
  if (!env.blockId) return;
  const updated = store.getState().blocksById[env.blockId];
  if (updated?.kind === "a2ui") a2uiHub.ingestBlock(updated, readA2uiBlob);
}

function attachDocumentTools(ctx: ControllerContext) {
  const detachFiles = attachFileRestoration(ctx);
  const navigation = createNavigationController(ctx);
  const viewers = createFileViewerController(ctx);
  return {
    handlers: { ...navigation.handlers, ...viewers.handlers },
    dispose() {
      detachFiles();
      navigation.dispose();
      viewers.dispose();
    },
  };
}

export function createObjectGraph(deps: ObjectGraphDeps): StaveObjectGraph {
  const viewStorage = resolveViewStorage(deps);
  const store = createStaveStore(deps.capabilities, viewStorage);
  const scheduler = new StaveScheduler();
  const { clearToastTimer, showToast } = createToastActions(scheduler, store);

  const ptyHub = new PtyChunkHub((id) => setTerminalExit(store, id));
  const a2uiHub = new A2uiSurfaceHub();
  const userInputHub = new UserInputPromptHub();
  let clefRef: ClefClient | null = null;
  const readA2uiBlob = (sessionId: string, sha256: string) => {
    if (!clefRef) return Promise.reject(new Error("ClefClient unavailable"));
    return clefRef.readBlob(sessionId, sha256);
  };
  const refresh = createWorkspaceRefresh(scheduler);
  const sync = new SyncCoordinator(store, (block) => {
    if (block.kind === "a2ui") return a2uiHub.ingestBlock(block, readA2uiBlob);
    if (syncContext) refresh.schedule(syncContext, block);
  });
  let syncContext: ControllerContext | null = null;
  const clef = new ClefClient(deps.native, {
    secondaryWindow: deps.windowId === null,
    onClosed: () => disconnectStore(store),
    onSyncDelta: (delta) => {
      sync.handleSyncDelta(delta);
      if (syncContext && delta.op === SyncDeltaOp.TURN_COMPLETED)
        refresh.finish(syncContext, delta.sessionId);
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
    pendingSessions: new Map(),
    store,
    clef,
    sync,
    a2uiHub,
    native: deps.native,
    viewStorage,
    i18n,
    showToast,
  };
  syncContext = ctx;
  const files = attachDocumentTools(ctx);
  const chatHandlers = createChatHandlers(ctx);
  const ptyController = createPtyController(ctx, ptyHub);
  const browserController = createBrowserSlotController(
    ctx,
    createAnnotationBatchSender(ctx, chatHandlers)
  );
  const detachSessions = attachSessionRestoration(ctx);
  const registry = buildObjectGraphRegistry(ctx, clearToastTimer, {
    chatHandlers,
    portalHandlers: createPortalHandlers(ctx, userInputHub),
    documentHandlers: files.handlers,
    ptyHandlers: ptyController.handlers,
    browserHandlers: browserController.handlers,
  });

  const graph: StaveObjectGraph = {
    sideChat(id) {
      const binding = sideChatBinding(id, ctx, userInputHub, registry);
      if (!binding) return;
      return { ...graph, ...binding, sideChat: undefined, dispose: () => {} };
    },
    desktop: deps.native.desktop,
    dispatcher: createIntentDispatcher(registry, showToast),
    clef,
    scheduler,
    i18n,
    getState: () => store.getState(),
    subscribe: store.subscribe,
    clearPtyReplay: (id) => ptyHub.clearReplay(id),
    subscribePtyChunks: (sessionId, listener) => ptyHub.subscribe(sessionId, listener),
    subscribeA2uiSurface: (blockId, listener) => a2uiHub.subscribe(blockId, listener),
    getA2uiSurfaceSnapshot: (blockId) => a2uiHub.getSnapshot(blockId),
    applyEnvelope: (env) => receiveEnvelope(store, a2uiHub, env, readA2uiBlob),
    dispose: () => {
      detachSessions();
      files.dispose();
      ptyController.dispose();
      browserController.dispose();
      ptyHub.dispose();
      a2uiHub.dispose();
      userInputHub.dispose();
      clef.dispose();
      clearToastTimer();
      scheduler.disposeAll();
    },
  };
  return graph;
}
