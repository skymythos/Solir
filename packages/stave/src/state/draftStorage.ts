import { restoreReferences } from "./composerReferences";
import type { ViewStorage, ComposerView } from "./viewTypes";
import type { StaveState } from "./types";

function keyOf(prefs: ViewStorage, key: string) {
  return "solir.draft:" + prefs.windowId + ":" + key;
}

export function removeDraft(prefs: ViewStorage, key: string) {
  prefs.storage.remove(keyOf(prefs, key));
}

function decode(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const obj: unknown = JSON.parse(raw);
    if (obj && typeof obj === "object") return obj as Record<string, unknown>;
  } catch {
    return {};
  }
  return {};
}

function readQuote(raw: unknown): ComposerView["composerQuote"] {
  if (!raw || typeof raw !== "object") return null;
  const { text, sourceLabel, role, blockId, nonce } = raw as Record<string, unknown>;
  if (
    typeof text !== "string" ||
    typeof sourceLabel !== "string" ||
    typeof blockId !== "string" ||
    typeof nonce !== "number"
  )
    return null;
  if (role !== "assistant" && role !== "user") return null;
  return { text, sourceLabel, role, blockId, nonce };
}

export function restoreDraft(prefs: ViewStorage | undefined, key: string) {
  if (!prefs) return;
  const obj = decode(prefs.storage.getString(keyOf(prefs, key)));
  if (typeof obj.composerDraft !== "string" || typeof obj.draftCreationKey !== "string") return;
  const composerQuote = readQuote(obj.composerQuote);
  return {
    composerReferences: restoreReferences(obj.composerReferences),
    composerDraft: obj.composerDraft,
    draftCreationKey: obj.draftCreationKey,
    composerQuote,
    composerQuoteNonce: composerQuote?.nonce ?? 0,
  };
}

export function restoredLocation(prefs?: ViewStorage) {
  if (!prefs) return;
  const obj = decode(prefs.storage.getString("solir.focus:" + prefs.windowId));
  if (typeof obj.sessionId !== "string" || typeof obj.projectId !== "string") return;
  return { sessionId: obj.sessionId, projectId: obj.projectId || null };
}

function save(prefs: ViewStorage, key: string, view: ComposerView) {
  const { composerDraft, draftCreationKey, composerQuote, composerReferences } = view;
  if (!composerReferences.length && !composerQuote && !composerDraft && !draftCreationKey)
    return removeDraft(prefs, key);
  prefs.storage.setString(
    keyOf(prefs, key),
    JSON.stringify({ composerDraft, draftCreationKey, composerQuote, composerReferences })
  );
}

function changed(a: ComposerView, b: ComposerView) {
  return (
    a.composerReferences !== b.composerReferences ||
    a.composerQuote !== b.composerQuote ||
    a.composerDraft !== b.composerDraft ||
    a.draftCreationKey !== b.draftCreationKey
  );
}

export function persistDrafts(prefs: ViewStorage, prev: StaveState, next: StaveState) {
  if (prev.sessionViewKey !== next.sessionViewKey) {
    const raw = JSON.stringify({
      projectId: next.activeProjectId ?? "",
      sessionId: next.activeSessionId,
    });
    prefs.storage.setString("solir.focus:" + prefs.windowId, raw);
    save(prefs, next.sessionViewKey, next);
  }
  if (changed(prev, next) && prev.sessionViewKey === next.sessionViewKey)
    save(prefs, next.sessionViewKey, next);
  if (prev.backgroundViews === next.backgroundViews) return;
  for (const [key, view] of next.backgroundViews) {
    const previous = prev.backgroundViews.get(key);
    if (!previous || changed(previous, view)) save(prefs, key, view);
  }
}
