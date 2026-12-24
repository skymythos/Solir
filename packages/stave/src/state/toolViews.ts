import type { DiffFileSummary, GitStatusSummary } from "@solir/protocol";

interface ToolView {
  readonly activeWorkspaceTabId: string;
  readonly toolViews: ReadonlyMap<string, ToolOptions>;
  readonly workspaceTabs: readonly { readonly id: string }[];
}

export const REVIEW_SOURCES = [
  "session",
  "last-turn",
  "turn",
  "working",
  "unstaged",
  "staged",
  "branch",
  "commit",
] as const;
export type ReviewSource = (typeof REVIEW_SOURCES)[number];
export type FileNote = {
  readonly text: string;
  readonly comment: string;
  readonly line?: number;
  readonly endLine?: number;
  readonly page?: number;
};
export type ToolOptions = {
  readonly fileNote?: FileNote | null;
  readonly mode?: "source" | "preview" | "split";
  readonly wrap?: boolean;
  readonly compare?: boolean;
  readonly tree?: boolean;
  readonly treeWidth?: number;
  readonly treeFilter?: string;
  readonly changedOnly?: boolean;
  readonly hideGenerated?: boolean;
  readonly folded?: readonly string[];
  readonly scroll?: number;
  readonly cursor?: number;
  readonly source?: ReviewSource;
  readonly base?: string;
  readonly repository?: string;
  readonly focus?: string;
  readonly focusSeed?: string;
  readonly viewed?: readonly string[];
  readonly collapsed?: readonly string[];
  readonly expanded?: readonly string[];
  readonly diffMode?: "unified" | "split" | "auto";
  readonly wordDiff?: boolean;
  readonly hideImports?: boolean;
  readonly ignoreWhitespace?: boolean;
  readonly fullContext?: boolean;
  readonly rich?: boolean;
  readonly fontSize?: number;
  readonly zoom?: number;
  readonly page?: number;
  readonly browserComposer?: boolean;
  readonly previewEnabled?: boolean;
  readonly previewRotated?: boolean;
  readonly previewPreset?: import("./browserDevices").DeviceId;
  readonly previewWidth?: number;
  readonly previewHeight?: number;
};

export const RESET_FILE_QUERIES = {
  fileCatalog: undefined,
  fileSearch: undefined,
  searchRecall: undefined,
};

export type FileSearchLine = {
  readonly path: string;
  readonly line: number;
  readonly before: string;
  readonly match: string;
  readonly after: string;
};
export type FileSearch = {
  readonly id: string;
  readonly query: string;
  readonly fileMask: string;
  readonly directory: string;
  readonly status: "loading" | "ready" | "failed" | "unsupported" | "invalidMask";
  readonly matches: readonly FileSearchLine[];
  readonly limited: boolean;
  readonly skipped: boolean;
};
export type SearchRecall = {
  readonly queries: readonly string[];
  readonly masks: readonly string[];
  readonly fileMask: string;
};

export type TreePage = {
  readonly id: string;
  readonly status: "loading" | "ready" | "failed" | "unsupported";
  readonly filter?: string;
  readonly truncated: boolean;
  readonly files: readonly import("@solir/protocol").WorkspaceFileNode[];
};
export type TreeCatalog = {
  readonly id: string;
  readonly status: "loading" | "ready" | "failed";
  readonly truncated: boolean;
  readonly folders: ReadonlyMap<string, TreePage>;
  readonly search?: TreePage;
  readonly mention?: TreePage;
};

export type ReviewAnchor = {
  readonly noteId?: string;
  readonly filePath: string;
  readonly lineNumber: number | null;
  readonly lineStart?: number;
  readonly side?: "old" | "new";
  readonly lineText: string;
};

export type ReviewDirection = "up" | "down" | "all";
export type GapEdges = { readonly up: number; readonly down: number };
export type ReviewContext = {
  readonly id: string;
  readonly status: "loading" | "ready" | "failed";
  readonly patch: string;
  readonly edges: ReadonlyMap<number, GapEdges>;
  readonly gap: number;
  readonly direction: ReviewDirection;
};
export type ReviewMedia =
  | { readonly id: string; readonly status: "loading" | "evicted" | "failed" }
  | {
      readonly id: string;
      readonly status: "ready";
      readonly mime: string;
      readonly before: Uint8Array;
      readonly after: Uint8Array;
    };

export interface ReviewSnapshot {
  readonly turnId?: string;
  readonly historical?: boolean;
  readonly revision?: string;
  readonly git?: GitStatusSummary;
  readonly media?: ReadonlyMap<string, ReviewMedia>;
  readonly context?: ReadonlyMap<string, ReviewContext>;
  readonly id: string;
  readonly key: string;
  readonly status: "loading" | "stale" | "ready" | "failed" | "unsupported" | "unavailable";
  readonly files: readonly DiffFileSummary[];
}

export interface FileAttribution {
  readonly start: number;
  readonly count: number;
  readonly commit: string;
  readonly author: string;
  readonly timestamp: number;
  readonly summary: string;
}

export type AttributionRead = "loading" | "failed" | "unavailable" | readonly FileAttribution[];

const EMPTY: ToolOptions = {};

export function activeToolOptions(view: ToolView): ToolOptions {
  return view.toolViews.get(view.activeWorkspaceTabId) ?? EMPTY;
}

export function reviewKey(options: ToolOptions): string {
  const { source = "session", base = "", ignoreWhitespace = false, fullContext = false } = options;
  const parts = [source, base, ignoreWhitespace, fullContext];
  if (options.repository) parts.push(options.repository);
  return JSON.stringify(parts);
}

export function scopedReview(options: ToolOptions, privateCopy = false) {
  return Boolean(
    privateCopy ||
    options.repository ||
    (options.source && options.source !== "session") ||
    options.ignoreWhitespace ||
    options.fullContext
  );
}

export function retainToolViews(view: ToolView) {
  if (!view.toolViews.size) return view.toolViews;
  const keep = new Set(view.workspaceTabs.map((tab) => tab.id));
  if ([...view.toolViews.keys()].every((id) => keep.has(id))) return view.toolViews;
  return new Map([...view.toolViews].filter(([id]) => keep.has(id)));
}
