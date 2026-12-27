export const attachmentLimits = {
  fileBytes: 5 * 1024 * 1024,
  totalBytes: 10 * 1024 * 1024,
  files: 5,
  marks: 32,
  markChars: 2048,
} as const;
export const referenceLimits = { id: 4096, label: 512, guidance: 4000, text: 16_000 } as const;
export const sideChatCommand = "/side";

export type ImageMark = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
};

export const REFERENCE_KINDS = [
  "file",
  "folder",
  "chat",
  "agent",
  "live",
  "browser",
  "mcp",
  "app",
  "paste",
  "checks",
  "review",
] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
export type ComposerReference = {
  readonly id: string;
  readonly kind: ReferenceKind;
  readonly label: string;
  readonly text: string;
  readonly subtitle?: string;
  readonly guidance?: string;
};

export interface PendingAttachment {
  readonly markup?: { readonly source: string; readonly marks: readonly ImageMark[] };

  readonly filename: string;
  readonly content: Uint8Array;
}
