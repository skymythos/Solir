import { imageFileName } from "../state/imageFile";
import type { PendingAttachment } from "../state/viewTypes";
import type { ParsedIntentByKind } from "../intents";
import type { ControllerContext } from "./types";
function decodeBase64ToBytes(rawBase64: string): Uint8Array {
  const binary = atob(rawBase64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function decodeAttachment(filename: string, contentBase64: string) {
  const maxBytes = 5 * 1024 * 1024;
  if (contentBase64.length > Math.ceil(maxBytes / 3) * 4)
    throw new Error(filename + " exceeds 5 MiB");
  const content = decodeBase64ToBytes(contentBase64);
  if (content.byteLength > maxBytes) throw new Error(filename + " exceeds 5 MiB");
  return content;
}

export function checkAttachmentCapacity(
  files: ReadonlyMap<string, PendingAttachment>,
  count: number,
  file: PendingAttachment
) {
  const size = [...files.values()].reduce(
    (total, item) => total + item.content.byteLength,
    file.content.byteLength
  );
  if (count >= 5 || size > 10 * 1024 * 1024)
    throw new Error(file.filename + " exceeds the 5 file or 10 MiB limit");
}

function imageContents(name: string, src: string) {
  const match = /^data:image\/(?:png|jpeg|gif|webp|bmp|avif);base64,/i.exec(src);
  if (!match) throw new Error("Unsupported image");
  return decodeAttachment(name, src.slice(match[0].length));
}

export function applyMarkup(ctx: ControllerContext, intent: ParsedIntentByKind<"composer.markup">) {
  const { nonce, path, marks, source, rendered, name } = intent;
  const state = ctx.store.getState();
  checkDraft(state, intent);
  checkSource(state, intent);
  if (marks.length > 32 || marks.some((mark) => !validMark(mark)))
    throw new Error("Invalid annotation");
  const target = path ?? "draft:" + crypto.randomUUID() + "/" + name;
  const pendingAttachments = new Map(state.pendingAttachments);
  pendingAttachments.delete(target);
  const composerPreviews = new Map(state.composerPreviews);
  const next: PendingAttachment = {
    filename: imageFileName(name, rendered),
    content: imageContents(name, rendered),
    ...(marks.length > 0 && { markup: { source, marks } }),
  };
  if (source !== rendered) imageContents(name, source);
  const remaining = state.composerAttachments.filter((item) => item !== target);
  checkAttachmentCapacity(pendingAttachments, remaining.length, next);
  pendingAttachments.set(target, next);
  composerPreviews.set(target, rendered);
  const composerAttachments = (path && state.composerAttachments) || [...remaining, target];
  ctx.store.setState({
    pendingAttachments,
    composerPreviews,
    composerAttachments,
    composerDraftNonce: nonce + 1,
  });
}

function validMark(mark: import("../state/viewTypes").ImageMark) {
  const { x, y, width, height, text } = mark;
  return (
    [x, y, width, height].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
    x + width <= 1.0001 &&
    y + height <= 1.0001 &&
    text.length <= 2048 &&
    Boolean(text.trim())
  );
}

type ImageState = ReturnType<ControllerContext["store"]["getState"]>;
type Edit = ParsedIntentByKind<"composer.markup">;
function checkDraft(state: ImageState, { viewKey, nonce }: Edit) {
  if (
    state.sessionViewKey !== viewKey ||
    state.composerDraftNonce !== nonce ||
    state.composerSending ||
    state.composerReview
  )
    throw new Error("Draft changed");
}
function checkSource(state: ImageState, { path, source }: Edit) {
  const previous = path && state.pendingAttachments.get(path);
  if (
    path &&
    (!previous || (previous.markup?.source ?? state.composerPreviews.get(path)) !== source)
  )
    throw new Error("Image changed");
}
