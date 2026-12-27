import { detachedTabId } from "../state/workspaceTabs";
import { updateSessionView } from "../state/sessionView";
import type { AppshotCaptureItem, UnifiedAnnotationItem } from "@solir/protocol";
import { parseNonEmptyTrimmed } from "../types/values";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { ChatHandlers } from "./chatController";
import {
  appendComposerDraftSeed,
  applyDictationDictionary,
  formatAppshotDraftSeed,
  formatUnifiedAnnotationsPrompt,
} from "./delightFormatHelpers";
import type { ControllerContext } from "./types";

export { applyDictationDictionary, formatAppshotDraftSeed, formatUnifiedAnnotationsPrompt };

type DelightHandlers = Pick<
  ParsedIntentRegistry,
  | "window.setTabDetached"
  | "annotation.add"
  | "annotation.remove"
  | "annotation.clear"
  | "annotation.deliverAll"
  | "appshot.setMode"
  | "appshot.recordCapture"
  | "appshot.attachToComposer"
  | "appshot.clear"
  | "dictation.setActive"
  | "dictation.setDictionary"
  | "dictation.applyTranscript"
>;

async function deliverAllAnnotations(
  ctx: ControllerContext,
  chatHandlers: ChatHandlers,
  nextSeq: () => number
): Promise<void> {
  const state = ctx.store.getState();
  if (state.annotationDelivery) return;
  if (state.unifiedAnnotations.length === 0) {
    ctx.showToast(ctx.i18n.t("web:annotate.noNotes"));
    return;
  }
  const sessionId = parseNonEmptyTrimmed(state.activeSessionId);
  const cli = parseNonEmptyTrimmed(state.selectedCli);
  const prompt = parseNonEmptyTrimmed(formatUnifiedAnnotationsPrompt(state.unifiedAnnotations));
  const idempotencyKey = parseNonEmptyTrimmed(`unified-ann-${Date.now()}-${nextSeq()}`);
  if (!sessionId || !cli || !prompt || !idempotencyKey) return;
  const count = state.unifiedAnnotations.length;
  ctx.store.setState({ annotationDelivery: idempotencyKey });
  try {
    await chatHandlers["chat.send"]({
      kind: "chat.send",
      isolated: true,
      sessionId,
      prompt,
      cli,
      idempotencyKey,
    });
    if (!ctx.store.getState().processedIdempotencyKeys[idempotencyKey]) return;
    const sent = new Set(state.unifiedAnnotations);
    updateSessionView(ctx.store, state.sessionViewKey, (view) => ({
      unifiedAnnotations: view.unifiedAnnotations.filter((item) => !sent.has(item)),
    }));
    if (ctx.store.getState().sessionViewKey === state.sessionViewKey)
      ctx.showToast(ctx.i18n.t("web:annotate.sent", { count }));
  } finally {
    updateSessionView(ctx.store, state.sessionViewKey, (view) => {
      if (view.annotationDelivery === idempotencyKey) return { annotationDelivery: undefined };
    });
  }
}

function setTabDetached(ctx: ControllerContext, tabId: string, detached: boolean) {
  ctx.store.setState((s) => {
    if (s.detachedTabIds.includes(tabId) === detached) return s;
    if (!detached) return { detachedTabIds: s.detachedTabIds.filter((id) => id !== tabId) };
    const moved = s.workspaceTabs.find((tab) => detachedTabId(s.activeSessionId, tab.id) === tabId);
    const documents = new Map(s.documents);
    if (moved) documents.delete(moved.id);
    return { documents, detachedTabIds: [...s.detachedTabIds, tabId] };
  });
}

function createAppshotAndDictationHandlers(
  ctx: ControllerContext,
  nextSeq: () => number
): Pick<
  DelightHandlers,
  | "appshot.setMode"
  | "appshot.recordCapture"
  | "appshot.attachToComposer"
  | "appshot.clear"
  | "dictation.setActive"
  | "dictation.setDictionary"
  | "dictation.applyTranscript"
> {
  return {
    "appshot.setMode": (intent) => {
      ctx.store.setState({ appshotMode: intent.mode });
    },
    "appshot.recordCapture": (intent) => {
      const capture: AppshotCaptureItem = {
        id: `appshot-${Date.now()}-${nextSeq()}`,
        windowTitle: intent.windowTitle,
        mode: intent.mode,
        screenshotDataUrl: intent.screenshotDataUrl,
        axTreeText: intent.axTreeText,
        capturedAt: new Date().toISOString(),
      };
      ctx.store.setState({ latestAppshot: capture, appshotMode: intent.mode });
    },
    "appshot.attachToComposer": () => {
      const state = ctx.store.getState();
      if (!state.latestAppshot) {
        ctx.showToast("No appshot captured");
        return;
      }
      const formatted = formatAppshotDraftSeed(state.latestAppshot, state.appshotMode);
      ctx.store.setState((s) => ({
        composerDraft: appendComposerDraftSeed(s.composerDraft, formatted, "\n\n"),
        composerDraftNonce: s.composerDraftNonce + 1,
      }));
      ctx.showToast("Appshot attached to composer");
    },
    "appshot.clear": () => {
      ctx.store.setState({ latestAppshot: null });
    },
    "dictation.setActive": (intent) => {
      ctx.store.setState({ dictationActive: intent.active });
    },
    "dictation.setDictionary": (intent) => {
      ctx.store.setState({ dictationDictionary: intent.entries });
    },
    "dictation.applyTranscript": (intent) => {
      const state = ctx.store.getState();
      const corrected = applyDictationDictionary(intent.transcript, state.dictationDictionary);
      if (!corrected) return;
      ctx.store.setState((s) => ({
        dictationLastTranscript: corrected,
        composerDraft: appendComposerDraftSeed(s.composerDraft, corrected, " "),
        composerDraftNonce: s.composerDraftNonce + 1,
      }));
    },
  };
}

export function createDelightHandlers(
  ctx: ControllerContext,
  chatHandlers: ChatHandlers
): DelightHandlers {
  let localSeq = 0;
  const nextSeq = () => {
    localSeq += 1;
    return localSeq;
  };
  return {
    "window.setTabDetached": ({ tabId, detached }) => setTabDetached(ctx, tabId, detached),
    "annotation.add": (intent) => {
      if (intent.annotationId)
        return ctx.store.setState((s) => ({
          unifiedAnnotations: s.unifiedAnnotations.map((item) => {
            if (item.id !== intent.annotationId || item.targetPath !== intent.targetPath)
              return item;
            return { ...item, comment: intent.comment };
          }),
        }));
      const item: UnifiedAnnotationItem = {
        id: `uann-${Date.now()}-${nextSeq()}`,
        source: intent.source,
        targetPath: intent.targetPath,
        location: intent.location,
        excerpt: intent.excerpt,
        comment: intent.comment,
        createdAt: new Date().toISOString(),
      };
      ctx.store.setState((s) => ({ unifiedAnnotations: [...s.unifiedAnnotations, item] }));
    },
    "annotation.remove": (intent) => {
      ctx.store.setState((s) => ({
        unifiedAnnotations: s.unifiedAnnotations.filter((item) => item.id !== intent.annotationId),
      }));
    },
    "annotation.clear": () => {
      ctx.store.setState({ unifiedAnnotations: [] });
    },
    "annotation.deliverAll": () => deliverAllAnnotations(ctx, chatHandlers, nextSeq),
    ...createAppshotAndDictationHandlers(ctx, nextSeq),
  };
}
