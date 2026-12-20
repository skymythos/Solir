import type { IntentDispatcher } from "@solir/stave";

const GENERIC_IMAGE_NAMES = new Set(["image.png", "image.jpg", "image.jpeg", "image.webp"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "tiff", "heic"]);

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/heic": "heic",
};

function normalizeBasename(pathOrName: string): string {
  const parts = pathOrName.split(/[/\\]/);
  const last = parts[parts.length - 1] ?? pathOrName;
  return last.trim().toLowerCase();
}

export function isImageFilename(pathOrName: string): boolean {
  const name = normalizeBasename(pathOrName);
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_EXTENSIONS.has(name.slice(dot + 1));
}

export function previewMediaType(dataUrl: string): string | undefined {
  return /^data:(image\/[a-z]+);base64,/i.exec(dataUrl)?.[1];
}

export function extractBase64Payload(result: string | ArrayBuffer | null): string {
  if (typeof result !== "string") return "";
  const idx = result.indexOf(",");
  if (idx < 0) return "";
  return result.slice(idx + 1);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.addEventListener("loadend", () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else resolve("");
    });
    reader.readAsDataURL(file);
  });
}

export async function uploadComposerFiles(
  files: readonly File[],
  dispatch: IntentDispatcher["dispatch"],
  viewKey: string,
  filenameFor = resolvePastedFilename
) {
  const now = Date.now();
  const urls = await Promise.all(files.map(readFileAsDataUrl));
  await Promise.all(
    files.map((file, index) => {
      const dataUrl = urls[index] ?? "";
      const contentBase64 = extractBase64Payload(dataUrl);
      if (!contentBase64) return;
      return dispatch({
        kind: "composer.uploadAttachment",
        filename: filenameFor(file, index, now),
        contentBase64,
        viewKey,
        mediaType: previewMediaType(dataUrl),
      });
    })
  );
}

export function extractClipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  if (data.items) {
    const fromItems = Array.from(data.items)
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (fromItems.length > 0) return fromItems;
  }
  if (data.files) return Array.from(data.files);
  return [];
}

export function resolvePastedFilename(file: File, index: number, nowMs: number): string {
  const trimmed = file.name.trim();
  if (trimmed && !GENERIC_IMAGE_NAMES.has(trimmed.toLowerCase())) {
    return trimmed;
  }
  const mime = file.type.trim().toLowerCase();
  const ext = MIME_TO_EXT[mime] ?? "png";
  return `pasted-image-${nowMs}-${index + 1}.${ext}`;
}
