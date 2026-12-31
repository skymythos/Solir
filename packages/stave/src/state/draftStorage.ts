import { restoreReferences } from "./composerReferences";
import type { CliSelectionPatch } from "./cliSelection";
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

function isRuntimeOption(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !value.startsWith("-") &&
    !/\s/.test(value) &&
    !value.includes("\0")
  );
}

function readSelection(raw: unknown, targetCli?: string): CliSelectionPatch | undefined {
  if (!raw || typeof raw !== "object") return;
  const { cli, model, effort } = raw as Record<string, unknown>;
  if (!isRuntimeOption(cli) || !cli || !isRuntimeOption(model) || !isRuntimeOption(effort)) return;
  if (targetCli !== undefined && cli !== targetCli) return;
  return { selectedCli: cli, selectedModel: model, selectedEffort: effort };
}

export function restoreDraft(prefs: ViewStorage | undefined, key: string, targetCli?: string) {
  if (!prefs) return;
  const obj = decode(prefs.storage.getString(keyOf(prefs, key)));
  if (typeof obj.composerDraft !== "string" || typeof obj.draftCreationKey !== "string") return;
  const composerQuote = readQuote(obj.composerQuote);
  const composerReferences = restoreReferences(obj.composerReferences);
  if (!composerReferences.length && !composerQuote && !obj.composerDraft && !obj.draftCreationKey)
    return;
  return {
    ...readSelection(obj.selection, targetCli),
    composerReferences,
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

export function hasDraftContext(s: StaveState) {
  return [
    s.composerDraft,
    s.composerQuote,
    s.composerReferences.length,
    s.composerAttachments.length,
    s.pendingAttachments.size,
    s.composerMountedSkills.length,
    s.composerMountedMcps.length,
    s.ideEnabled,
    s.unifiedAnnotations.length,
  ].some(Boolean);
}

function hasStoredContent(view: ComposerView) {
  return Boolean(
    view.composerReferences.length ||
    view.composerQuote ||
    view.composerDraft ||
    view.draftCreationKey
  );
}

function save(prefs: ViewStorage, key: string, view: ComposerView) {
  if (!hasStoredContent(view)) return removeDraft(prefs, key);
  const { composerDraft, draftCreationKey, composerQuote, composerReferences } = view;
  const selection = {
    cli: view.selectedCli,
    model: view.selectedModel,
    effort: view.selectedEffort,
  };
  prefs.storage.setString(
    keyOf(prefs, key),
    JSON.stringify({
      composerDraft,
      draftCreationKey,
      composerQuote,
      composerReferences,
      selection,
    })
  );
}

function changed(a: ComposerView, b: ComposerView) {
  if (
    a.composerReferences !== b.composerReferences ||
    a.composerQuote !== b.composerQuote ||
    a.composerDraft !== b.composerDraft ||
    a.draftCreationKey !== b.draftCreationKey
  )
    return true;
  if (!hasStoredContent(b)) return false;
  return (
    a.selectedCli !== b.selectedCli ||
    a.selectedModel !== b.selectedModel ||
    a.selectedEffort !== b.selectedEffort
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
