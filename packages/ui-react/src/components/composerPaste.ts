const GENERIC_IMAGE_NAMES = new Set(["image.png", "image.jpg", "image.jpeg", "image.webp"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "tiff", "heic"]);
const MAX_PREVIEW_ENTRIES = 24;

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/heic": "heic",
};

const previewByBasename = new Map<string, string>();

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

export function registerAttachmentPreview(filename: string, dataUrl: string): void {
  if (!dataUrl.startsWith("data:image/")) return;
  const key = normalizeBasename(filename);
  if (!key) return;
  previewByBasename.delete(key);
  previewByBasename.set(key, dataUrl);
  if (previewByBasename.size > MAX_PREVIEW_ENTRIES) {
    const oldest = previewByBasename.keys().next().value;
    if (oldest) previewByBasename.delete(oldest);
  }
}

export function getAttachmentPreview(pathOrName: string): string | null {
  const key = normalizeBasename(pathOrName);
  return previewByBasename.get(key) ?? null;
}

export function clearAttachmentPreview(pathOrName: string): void {
  const key = normalizeBasename(pathOrName);
  previewByBasename.delete(key);
}

export function extractBase64Payload(result: string | ArrayBuffer | null): string {
  if (typeof result !== "string") return "";
  const idx = result.indexOf(",");
  if (idx < 0) return "";
  return result.slice(idx + 1);
}

export function readFileAsDataUrl(
  file: File,
  onDone: (dataUrl: string, base64: string) => void
): void {
  const reader = new FileReader();
  reader.addEventListener("load", () => {
    if (typeof reader.result !== "string") {
      onDone("", "");
      return;
    }
    onDone(reader.result, extractBase64Payload(reader.result));
  });
  reader.readAsDataURL(file);
}

export function readFileAsBase64(file: File, onDone: (base64: string) => void): void {
  readFileAsDataUrl(file, (_dataUrl, base64) => onDone(base64));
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
