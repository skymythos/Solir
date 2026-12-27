import { isWebScheme } from "../types/browser";
import { updateSessionView } from "../state/sessionView";
import type { StaveState } from "../state/types";
import { parseNonEmptyTrimmed } from "../types/values";
import type { BrowserAnnotationItem } from "../state/viewTypes";
import type { PendingAttachment } from "../types/composer";
import type { ChatHandlers } from "./chatController";
import { checkAttachmentCapacity, decodeAttachment, uploadForSend } from "./composerController";
import { showErrorToast, type ControllerContext } from "./types";

const JPEG_PREFIX = "data:image/jpeg;base64,";

function selectedImages(items: readonly BrowserAnnotationItem[]) {
  const files = new Map<string, PendingAttachment>();
  items.forEach((item, index) => {
    const image = item.thumbnailDataUrl;
    if (!image) return;
    if (!image.startsWith(JPEG_PREFIX)) throw new Error("Unsupported annotation image format");
    const filename = "annotation-" + (index + 1) + ".jpg";
    const content = decodeAttachment(filename, image.slice(JPEG_PREFIX.length));
    if (
      content[0] !== 0xff ||
      content[1] !== 0xd8 ||
      content.at(-2) !== 0xff ||
      content.at(-1) !== 0xd9
    )
      throw new Error("Invalid annotation image");
    const file = { filename, content };
    checkAttachmentCapacity(files, files.size, file);
    files.set(item.id, file);
  });
  return files;
}

async function sendBatch(ctx: ControllerContext, chat: ChatHandlers, text: string) {
  const state = ctx.store.getState();
  const sessionId = parseNonEmptyTrimmed(state.activeSessionId);
  const cli = parseNonEmptyTrimmed(state.selectedCli);
  const prompt = parseNonEmptyTrimmed(text);
  const idempotencyKey = parseNonEmptyTrimmed("browser-ann-" + crypto.randomUUID());
  if (!sessionId || !cli) throw new Error("Select a thread and runtime to send annotations");
  if (!prompt || !idempotencyKey) return false;
  const pendingAttachments = selectedImages(state.browserAnnotations);
  const target = state.sessions.find((s) => s.id === sessionId);
  if (pendingAttachments.size && target?.executionEnv === "remote")
    throw new Error("Remote sessions do not support local attachments");
  const attachments = await uploadForSend(ctx, { pendingAttachments }, sessionId, [
    ...pendingAttachments.keys(),
  ]);
  assertSameTarget(state, ctx.store.getState());
  await chat["chat.send"]({
    kind: "chat.send",
    isolated: true,
    sessionId,
    prompt,
    cli,
    attachments,
    idempotencyKey,
  });
  return Boolean(ctx.store.getState().processedIdempotencyKeys[idempotencyKey]);
}

export function createAnnotationBatchSender(ctx: ControllerContext, chat: ChatHandlers) {
  const pending = new Set<string>();
  return async (text: string) => {
    const key = ctx.store.getState().sessionViewKey;
    if (pending.has(key)) return false;
    pending.add(key);
    try {
      return await sendBatch(ctx, chat, text);
    } catch (error) {
      showErrorToast(ctx, error, "Failed to send annotations");
      return false;
    } finally {
      pending.delete(key);
    }
  };
}

function assertSameTarget(state: StaveState, current: StaveState) {
  if (
    current.sessionViewKey !== state.sessionViewKey ||
    current.activeSessionId !== state.activeSessionId ||
    current.selectedCli !== state.selectedCli ||
    current.selectedModel !== state.selectedModel ||
    current.browserAnnotations !== state.browserAnnotations
  )
    throw new Error("Thread or annotations changed. Review and send again.");
}

export async function finishAnnotationBatch(ctx: ControllerContext, state: StaveState) {
  const tabId = state.activeBrowserTabId;
  updateSessionView(ctx.store, state.sessionViewKey, (view) => {
    const browserAnnotations = view.browserAnnotations.filter(
      (item) => !state.browserAnnotations.includes(item)
    );
    return {
      browserAnnotations,
      browserAnnotationExit: false,
      browserAnnotationMode: view.browserAnnotationMode && browserAnnotations.length > 0,
    };
  });
  const current = ctx.store.getState();
  if (
    current.sessionViewKey !== state.sessionViewKey ||
    current.activeBrowserTabId !== tabId ||
    current.browserAnnotations.length
  )
    return;
  ctx.store.setState({ activeTab: "chat" });
  const bridge = ctx.native.desktop.browser;
  if (bridge && tabId) {
    await bridge.invoke({ op: "setAnnotationMode", tabId, enabled: false }).catch(() => null);
    await bridge.invoke({ op: "syncAnnotationPins", tabId, pins: [] }).catch(() => null);
  }
}

function formatAnnotationPageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!isWebScheme(parsed.protocol) || parsed.origin === "null") return "[private URL]";
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "[private URL]";
  }
}

export function formatBrowserAnnotationsPrompt(
  items: readonly BrowserAnnotationItem[],
  extraPrompt?: string
): string {
  const lines: string[] = [`Browser UI Annotations (${items.length}):`, ""];
  items.forEach((item, idx) => {
    lines.push(`${idx + 1}. Page: ${formatAnnotationPageUrl(item.url)}`);
    lines.push(`   Element: <${item.tagName}> \`${item.selector}\``);
    if (item.area) {
      const { x, y, width, height } = item.rect;
      lines.push(
        "   Selection in viewport pixels: " +
          [x, y, width, height].join(", ") +
          " (x, y, width, height)"
      );
    }
    if (item.textExcerpt) {
      lines.push(`   Text: "${item.textExcerpt}"`);
    }
    if (item.style && Object.keys(item.style).length) {
      lines.push("   Requested adjustments: " + JSON.stringify(item.style));
    }
    const note = item.comment.trim() || "Inspect and improve this UI element.";
    lines.push(`   Note: ${note}`);
    lines.push("");
  });
  const suffix = extraPrompt?.trim();
  if (suffix) {
    lines.push(suffix);
  }
  return lines.join("\n").trim();
}
