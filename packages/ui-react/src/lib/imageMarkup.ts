import { attachmentLimits } from "@solir/stave";
import type { ImageMark } from "@solir/stave";

const encodingChunkBytes = 16 * 1024;
export const imageZoom = { minimum: 25, maximum: 400 } as const;
const minimumRegionEdge = 0.008;
const minimumMarkerRadius = 6;
const minimumStrokeWidth = 2;
const maximumPngChars = 6990500;

export type Point = { readonly x: number; readonly y: number };
export type GalleryImage = {
  readonly path: string;
  readonly name: string;
  readonly sessionId?: string;
};
export function markRegion(start: Point, end: Point): ImageMark {
  const width = Math.abs(end.x - start.x),
    height = Math.abs(end.y - start.y);
  if (width < minimumRegionEdge || height < minimumRegionEdge)
    return { ...start, width: 0, height: 0, text: "" };
  return { x: Math.min(end.x, start.x), y: Math.min(end.y, start.y), width, height, text: "" };
}
function imageMedia(bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith("\x89PNG")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("BM")) return "image/bmp";
  if (head.endsWith("WEBP")) return "image/webp";
  if (head.endsWith("ftypavif")) return "image/avif";
  return undefined;
}
export function pictureUri(bytes: Uint8Array) {
  if (bytes.byteLength > attachmentLimits.fileBytes) throw new Error("Image too large");
  const mime = imageMedia(bytes);
  if (!mime) throw new Error("Invalid image");
  const pieces = [];
  for (let offset = 0; offset < bytes.length; offset += encodingChunkBytes)
    pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + encodingChunkBytes)));
  return "data:" + mime + ";base64," + btoa(pieces.join(""));
}
function drawNote(ctx: CanvasRenderingContext2D, note: ImageMark, index: number) {
  const { width, height } = ctx.canvas;
  const radius = Math.max(minimumMarkerRadius, Math.round(Math.min(width, height) / 42));
  const x = note.x * width,
    y = note.y * height;
  ctx.strokeStyle = "#216bfa";
  ctx.lineWidth = Math.max(minimumStrokeWidth, radius / 5);
  if (note.width) ctx.strokeRect(x, y, note.width * width, note.height * height);
  const px = Math.max(radius, Math.min(width - radius, x));
  const py = Math.max(radius, Math.min(height - radius, y));
  ctx.beginPath();
  ctx.arc(px, py, radius, 0, Math.PI * 2);
  ctx.fillStyle = "#216bfa";
  ctx.fill();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold " + radius + "px sans-serif";
  ctx.fillStyle = "white";
  ctx.fillText(String(index + 1), px, py);
}
export function annotatedImage(img: HTMLImageElement, marks: readonly ImageMark[]) {
  if (!marks.length) return img.src;
  if (!img.naturalWidth || !img.naturalHeight) throw new Error("Image unavailable");
  const scale = Math.min(1, 3072 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = img.ownerDocument.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  try {
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    marks.forEach((mark, index) => drawNote(ctx, mark, index));
    const png = canvas.toDataURL("image/png");
    if (png.length < maximumPngChars) return png;
    return canvas.toDataURL("image/jpeg", 0.9);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
