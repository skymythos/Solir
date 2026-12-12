import type { AppshotCaptureItem, UnifiedAnnotationItem } from "@solir/protocol";
import { parseNonEmptyTrimmed, type ParsedIntentRegistry } from "../intents";
import type { ChatHandlers } from "./chatController";
import {
  appendComposerDraftSeed,
  applyDictationDictionary,
  formatAppshotDraftSeed,
  formatUnifiedAnnotationsPrompt,
} from "./delightFormatHelpers";
import type { ControllerContext } from "./types";

export { applyDictationDictionary, formatAppshotDraftSeed, formatUnifiedAnnotationsPrompt };

export type DelightHandlers = Pick<
  ParsedIntentRegistry,
  | "window.detachTab"
  | "window.restoreTab"
  | "window.markDetachedClosed"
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
  if (state.unifiedAnnotations.length === 0) {
    ctx.showToast("No annotations queued");
    return;
  }
  const sessionId = parseNonEmptyTrimmed(state.activeSessionId);
  const cli = parseNonEmptyTrimmed(state.selectedCli);
  const prompt = parseNonEmptyTrimmed(formatUnifiedAnnotationsPrompt(state.unifiedAnnotations));
  const idempotencyKey = parseNonEmptyTrimmed(`unified-ann-${Date.now()}-${nextSeq()}`);
  if (!sessionId || !cli || !prompt || !idempotencyKey) return;
  const count = state.unifiedAnnotations.length;
  const prevToast = state.toastMessage;
  await chatHandlers["chat.send"]({
    kind: "chat.send",
    sessionId,
    prompt,
    cli,
    idempotencyKey,
  });
  if (ctx.store.getState().toastMessage !== prevToast) return;
  ctx.store.setState({ unifiedAnnotations: [] });
  ctx.showToast(`Delivered ${count} annotation(s)`);
}

function createWindowHandlers(
  ctx: ControllerContext
): Pick<DelightHandlers, "window.detachTab" | "window.restoreTab" | "window.markDetachedClosed"> {
  return {
    "window.detachTab": (intent) => {
      ctx.store.setState((s) => {
        if (s.detachedTabIds.includes(intent.tabId)) return s;
        return { detachedTabIds: [...s.detachedTabIds, intent.tabId] };
      });
      ctx.showToast(`Detached "${intent.title}"`);
    },
    "window.restoreTab": (intent) => {
      ctx.store.setState((s) => {
        const detachedTabIds = s.detachedTabIds.filter((id) => id !== intent.tabId);
        const hasTab = s.workspaceTabs.some((tab) => tab.id === intent.tabId);
        if (!hasTab) return { detachedTabIds };
        return { detachedTabIds, activeWorkspaceTabId: intent.tabId };
      });
      ctx.showToast("Restored tab to workspace");
    },
    "window.markDetachedClosed": (intent) => {
      ctx.store.setState((s) => ({
        detachedTabIds: s.detachedTabIds.filter((id) => id !== intent.tabId),
      }));
    },
  };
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
        appName: intent.appName,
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
        composerDraftSeed: appendComposerDraftSeed(s.composerDraftSeed, formatted, "\n\n"),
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
        composerDraftSeed: appendComposerDraftSeed(s.composerDraftSeed, corrected, " "),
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
    ...createWindowHandlers(ctx),
    "annotation.add": (intent) => {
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
