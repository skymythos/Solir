import { optBool, reqStrArray, type RawIntentObject as Obj } from "./externalFields";
import type { StorageHostAppIntent } from "./storageHostTypes";

export type StorageHostIntentKind = StorageHostAppIntent["kind"];

export const EXTERNAL_STORAGE_HOST_PARSERS: Readonly<
  Record<StorageHostIntentKind, (o: Obj) => StorageHostAppIntent>
> = {
  "tools.detectHostApps": () => ({ kind: "tools.detectHostApps" }),
  "storage.cleanupScan": () => ({ kind: "storage.cleanupScan" }),
  "storage.cleanupRun": (o) => ({
    kind: "storage.cleanupRun",
    categoryIds: reqStrArray(o, "categoryIds", "storage.cleanupRun"),
    compactColdSessions: optBool(o, "compactColdSessions", "storage.cleanupRun"),
    rebuildSearchIndex: optBool(o, "rebuildSearchIndex", "storage.cleanupRun"),
  }),
};
