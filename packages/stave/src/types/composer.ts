import type { JsonObject } from "./json";
import type { ProjectPane } from "./threadPanel";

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

export type ThreadPanelAction =
  | ({
      readonly kind: "project.select";
      readonly projectId: string | null;
      readonly reveal?: { readonly viewKey: string; readonly threadId: string };
    } & JsonObject)
  | ({
      readonly kind: "project.threads";
      readonly viewKey: string;
      readonly pane: ProjectPane;
      readonly id?: string;
    } & JsonObject)
  | ({
      readonly kind: "project.threadOptions";
      readonly expectedRevision?: string;
      readonly toolId?: string;
      readonly viewKey: string;
      readonly id?: string;
      readonly model: string;
      readonly effort: string;
      readonly note?: string;
    } & JsonObject)
  | ({
      readonly kind: "project.selectThread";
      readonly viewKey: string;
      readonly id: string;
      readonly selected: boolean;
    } & JsonObject)
  | ({
      readonly kind: "project.startThreads";
      readonly viewKey: string;
      readonly ids: readonly string[];
      readonly coordinationRevision?: string;
    } & JsonObject)
  | ({
      readonly kind: "project.resolveThread";
      readonly viewKey: string;
      readonly id: string;
      readonly runId: string;
      readonly expectedVersion: number;
      readonly resolved: boolean;
    } & JsonObject)
  | ({
      readonly kind: "project.returnThread";
      readonly viewKey: string;
      readonly id: string;
      readonly closePanel?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "sidechat.close";
      readonly token: string;
      readonly discard: boolean;
      readonly skip?: boolean;
    } & JsonObject)
  | ({ readonly kind: "sidechat.append"; readonly blockId: string } & JsonObject)
  | ({
      readonly kind: "sidechat.open";
      readonly targetId?: string;
      readonly replaceTabId?: string;
      readonly blockId?: string;
      readonly quote?: string;
      readonly prompt?: string;
      readonly queueItemId?: string;
    } & JsonObject);
