import {
  ClefOp,
  StorageCleanupRunRequestSchema,
  StorageCleanupRunResponseSchema,
  StorageCleanupScanRequestSchema,
  StorageCleanupScanResponseSchema,
  type StorageCleanupRunResult,
  type StorageCleanupScanResult,
} from "@solir/protocol";
import {
  mapStorageCleanupRunResponse,
  mapStorageCleanupScanResponse,
} from "../clef/storageCleanupMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";

export type StorageCleanupHandlers = Pick<
  ParsedIntentRegistry,
  "storage.cleanupScan" | "storage.cleanupRun"
>;

function applyCleanedCategoriesToScan(
  scan: StorageCleanupScanResult | null,
  categoryIds: readonly string[]
): StorageCleanupScanResult | null {
  if (!scan || categoryIds.length === 0) return scan;
  const cleanedSet = new Set(categoryIds);
  let totalBytes = 0;
  const categories = scan.categories.map((cat) => {
    if (!cleanedSet.has(cat.id)) {
      totalBytes += cat.bytes;
      return cat;
    }
    return { ...cat, bytes: 0, itemCount: 0 };
  });
  return { totalBytes, categories };
}

function formatCleanupToast(result: StorageCleanupRunResult): string {
  if (result.itemsRemoved > 0) {
    return `Cleaned ${result.itemsRemoved} storage item(s)`;
  }
  if (result.sessionsArchived > 0) {
    return `Compacted ${result.sessionsArchived} cold session(s)`;
  }
  if (result.indexRebuilt) {
    return "Rebuilt search index";
  }
  return "Storage cleanup complete";
}

async function handleStorageCleanupScan(ctx: ControllerContext): Promise<void> {
  ctx.store.setState({ storageCleanupBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to scan storage usage", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.STORAGE_CLEANUP_SCAN,
        reqSchema: StorageCleanupScanRequestSchema,
        reqInit: {},
        resSchema: StorageCleanupScanResponseSchema,
      });
      ctx.store.setState({ storageCleanupScan: mapStorageCleanupScanResponse(res) });
    });
  } finally {
    ctx.store.setState({ storageCleanupBusy: false });
  }
}

async function handleStorageCleanupRun(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"storage.cleanupRun">
): Promise<void> {
  ctx.store.setState({ storageCleanupBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to run storage cleanup", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.STORAGE_CLEANUP_RUN,
        reqSchema: StorageCleanupRunRequestSchema,
        reqInit: {
          categoryIds: [...intent.categoryIds],
          compactColdSessions: intent.compactColdSessions,
          rebuildSearchIndex: intent.rebuildSearchIndex,
        },
        resSchema: StorageCleanupRunResponseSchema,
      });
      const result = mapStorageCleanupRunResponse(res);
      ctx.store.setState((s) => ({
        lastStorageCleanupResult: result,
        storageCleanupScan: applyCleanedCategoriesToScan(s.storageCleanupScan, intent.categoryIds),
      }));
      ctx.showToast(formatCleanupToast(result));
    });
  } finally {
    ctx.store.setState({ storageCleanupBusy: false });
  }
}

export function createStorageCleanupHandlers(ctx: ControllerContext): StorageCleanupHandlers {
  return {
    "storage.cleanupScan": () => handleStorageCleanupScan(ctx),
    "storage.cleanupRun": (intent) => handleStorageCleanupRun(ctx, intent),
  };
}
