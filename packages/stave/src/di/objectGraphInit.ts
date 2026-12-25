import type {
  BlockStructuralDescriptor,
  ConversationDetailMode,
  FollowUpQueueMode,
  StreamBlock,
} from "@solir/protocol";
import {
  LOCALE_STORAGE_KEY,
  createSolirI18n,
  parseLocalePreference,
  resolveLocale,
  type I18nInstance,
} from "@solir/i18n";
import { parseThemePreference, type NativeModules } from "@solir/native-spec";
import type { A2uiBlobReader } from "../a2ui/types";
import type { A2uiSurfaceHub } from "../controllers/a2uiSurfaceHub";
import {
  assertInv08StateSafety,
  buildSessionBlockDescriptors,
  parseSessionBookmarks,
  TIMELINE_BOOKMARKS_STORAGE_KEY,
  type StaveStoreApi,
} from "../state/store";

export function seedInitialBlocks(
  store: StaveStoreApi,
  a2uiHub: A2uiSurfaceHub,
  seedBlocks?: Readonly<Record<string, readonly StreamBlock[]>>,
  readBlob?: A2uiBlobReader
): void {
  if (!seedBlocks) return;
  const blocksById: Record<string, StreamBlock> = {};
  const blockIdsBySession: Record<string, string[]> = {};
  const blockDescriptorsBySession: Record<string, readonly BlockStructuralDescriptor[]> = {};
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
    blockDescriptorsBySession[sessionId] = buildSessionBlockDescriptors(list);
  }
  store.setState({
    activeSessionId: sessionBlockLruOrder[0] ?? "",
    blocksById,
    blockIdsBySession,
    blockDescriptorsBySession,
    loadedSessionIds,
    sessionBlockLruOrder,
  });
}

function parseConversationDetailMode(raw: string | null | undefined): ConversationDetailMode {
  if (raw === "STEPS_PROSE") return "STEPS_PROSE";
  return "STEPS_COMMANDS";
}

function parseFollowUpQueueMode(raw: string | null | undefined): FollowUpQueueMode {
  if (raw === "steer" || raw === "interrupt") return "steer";
  return "queue";
}

export function hydrateStoragePreferences(
  store: StaveStoreApi,
  native: NativeModules
): I18nInstance {
  const themePreference = parseThemePreference(native.storage.getString("color-scheme"));
  const conversationDetailMode = parseConversationDetailMode(
    native.storage.getString("conversation-detail-mode")
  );
  const followUpQueueMode = parseFollowUpQueueMode(
    native.storage.getString("follow-up-queue-mode")
  );
  const localePreference = parseLocalePreference(native.storage.getString(LOCALE_STORAGE_KEY));
  const resolvedLocale = resolveLocale(localePreference);
  const bookmarkedBlockIdsBySession = parseSessionBookmarks(
    native.storage.getString(TIMELINE_BOOKMARKS_STORAGE_KEY)
  );
  const i18n = createSolirI18n(resolvedLocale);
  store.setState({
    themePreference,
    conversationDetailMode,
    followUpQueueMode,
    showPredictions: native.storage.getString("show-predictions") !== "false",
    acceptedPrediction: native.storage.getString("accepted-prediction") === "true",
    localePreference,
    resolvedLocale,
    bookmarkedBlockIdsBySession,
  });
  native.hostUI.setColorScheme(themePreference);
  return i18n;
}
