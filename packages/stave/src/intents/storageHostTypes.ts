import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type StorageHostAppIntent =
  | ({ readonly kind: "tools.detectHostApps" } & JsonObject)
  | ({ readonly kind: "storage.cleanupScan" } & JsonObject)
  | ({
      readonly kind: "storage.cleanupRun";
      readonly categoryIds: readonly string[];
      readonly compactColdSessions?: boolean;
      readonly rebuildSearchIndex?: boolean;
    } & JsonObject);

export type StorageHostParsedOverrides = {
  readonly "workspace.openInHost": {
    readonly kind: "workspace.openInHost";
    readonly path: NonEmptyTrimmedString;
    readonly app?: NonEmptyTrimmedString;
  };
  readonly "storage.cleanupRun": {
    readonly kind: "storage.cleanupRun";
    readonly categoryIds: readonly NonEmptyTrimmedString[];
    readonly compactColdSessions: boolean;
    readonly rebuildSearchIndex: boolean;
  };
};
