import type { I18nInstance } from "@solir/i18n";
import type { SyncDelta, SyncSnapshot } from "@solir/protocol";
import type { OnUserInputRequest } from "../clef/reverseUserInput";
import type { SyncCoordinator } from "../controllers/syncController";
import type { StaveStoreApi } from "../state/types";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { createProjectNotices } from "./projectNotices";
import { UserInputPromptHub } from "./userInputHub";

export interface SessionHost {
  readonly native: NativeModules;
  readonly capabilities: Capabilities;
  readonly windowId?: string | null;
  readonly windowVisible?: () => boolean;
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

function primaryNotices(deps: SessionHost) {
  if (deps.windowId === null || !deps.capabilities.supportsLocalPty) return;
  return createProjectNotices(deps.native, deps.windowVisible ?? (() => true));
}

export function bindSessionEvents(
  deps: SessionHost,
  store: StaveStoreApi,
  sync: SyncCoordinator,
  language: () => I18nInstance | undefined
) {
  const userInputHub = new UserInputPromptHub();
  const notices = primaryNotices(deps);
  const onUserInputRequest: OnUserInputRequest = (prompt, respond) => {
    const before = store.getState();
    const accepted = userInputHub.register(store, prompt, respond);
    const i18n = language();
    if (i18n) notices?.observe(before, store.getState(), prompt.sessionId, i18n);
    return accepted;
  };
  function apply(delta: SyncDelta) {
    const before = store.getState();
    sync.handleSyncDelta(delta);
    userInputHub.reconcile(before, store);
    const i18n = language();
    if (i18n) notices?.observe(before, store.getState(), delta, i18n);
  }
  function onSyncSnapshot(snapshot: SyncSnapshot) {
    const before = store.getState();
    sync.handleSyncSnapshot(snapshot);
    userInputHub.reconcile(before, store);
  }
  function onClosed() {
    userInputHub.dispose();
    disconnectStore(store);
  }
  const callbacks = {
    onClosed,
    onSyncSnapshot,
    onUserInputRequest,
    secondaryWindow: deps.windowId === null,
  };
  return { userInputHub, preferences: notices?.settings, callbacks, apply };
}
