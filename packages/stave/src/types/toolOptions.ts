export const reviewLimits = {
  rangeLines: 1000,
  noteChars: 8192,
  replyChars: 16000,
  cachedItems: 8,
  concurrentLoads: 2,
} as const;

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

export type ReviewAnchor = {
  readonly noteId?: string;
  readonly filePath: string;
  readonly lineNumber: number | null;
  readonly lineStart?: number;
  readonly side?: "old" | "new";
  readonly lineText: string;
};

export type ReviewDirection = "up" | "down" | "all";
