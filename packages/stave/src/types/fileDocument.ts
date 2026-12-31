import type { ReadFileResponse } from "@solir/protocol";
import type { CodePoint } from "./navigation";
import type { ToolOptions } from "./toolOptions";

export interface FileAttribution {
  readonly start: number;
  readonly count: number;
  readonly commit: string;
  readonly author: string;
  readonly timestamp: number;
  readonly summary: string;
}

export type AttributionRead = "loading" | "failed" | "unavailable" | readonly FileAttribution[];

export interface FileDocument {
  readonly document?: import("@solir/protocol").OfficeDocument;
  readonly viewer?: import("./viewerTypes").ViewerState;
  readonly totalSize?: number;
  readonly missing?: boolean;
  readonly redacted?: boolean;
  readonly attribution?: AttributionRead;
  readonly path: string;
  readonly projectId: string;
  readonly requestId: string;
  readonly content: string | null;
  readonly revision: string | null;
  readonly mediaType: string | null;
  readonly rawBytes: Uint8Array | null;
  readonly isBinary: boolean;
  readonly truncated: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly conflict: string | null;
  readonly highlightLine: number | null;
  readonly reveal?: CodePoint;
  readonly draft?: string;
}

export interface DocumentCollection {
  readonly documents: ReadonlyMap<string, FileDocument>;
}

export const EMPTY_FILE: FileDocument = {
  path: "",
  projectId: "",
  requestId: "",
  content: null,
  revision: null,
  mediaType: null,
  rawBytes: null,
  isBinary: false,
  truncated: false,
  loading: false,
  saving: false,
  error: null,
  conflict: null,
  highlightLine: null,
};

export function selectedFile(
  view: DocumentCollection & { readonly activeWorkspaceTabId: string }
): FileDocument {
  return view.documents.get(view.activeWorkspaceTabId) ?? EMPTY_FILE;
}

type Payload = Pick<
  FileDocument,
  "truncated" | "redacted" | "isBinary" | "rawBytes" | "content" | "document"
>;
export function completeFile(file: Payload) {
  if (file.truncated || file.redacted) return false;
  if (file.document) return !!file.document.sections.length && file.content !== null;
  if (file.isBinary) return !!file.rawBytes?.byteLength;
  return file.content !== null;
}

export function completeEditable(file: Payload) {
  return (!file.isBinary || !!file.document) && completeFile(file);
}

export function completeText(file: Payload) {
  return !file.isBinary && completeFile(file);
}

export function protectedFile(
  view: DocumentCollection & { readonly toolViews: ReadonlyMap<string, ToolOptions> },
  tabId: string
): boolean {
  const file = view.documents.get(tabId);
  return (
    file?.draft !== undefined ||
    Boolean(file?.saving || view.toolViews.get(tabId)?.fileNote?.comment.trim())
  );
}

export function sourceDocument(
  projectId: string,
  relPath: string,
  file: ReadFileResponse,
  line?: number
): FileDocument {
  return {
    ...EMPTY_FILE,
    projectId,
    path: relPath,
    content: file.content,
    highlightLine: line ?? null,
    revision: file.revision,
    redacted: file.redacted,
    truncated: file.truncated,
    mediaType: file.mediaType,
    isBinary: file.isBinary,
    rawBytes: file.rawBytes,
    totalSize: Number(file.totalSize),
  };
}
