import type {
  StorageCleanupCategory,
  StorageCleanupCategorySummary,
  StorageCleanupRunResponse,
  StorageCleanupRunResult,
  StorageCleanupScanResponse,
  StorageCleanupScanResult,
} from "@solir/protocol";

export function mapStorageCleanupCategory(
  pb: StorageCleanupCategory
): StorageCleanupCategorySummary {
  return {
    id: pb.id,
    label: pb.label,
    bytes: Number(pb.bytes),
    itemCount: pb.itemCount,
    safeDefault: pb.safeDefault,
  };
}

export function mapStorageCleanupScanResponse(
  pb: StorageCleanupScanResponse
): StorageCleanupScanResult {
  return {
    totalBytes: Number(pb.totalBytes),
    categories: pb.categories.map(mapStorageCleanupCategory),
  };
}

export function mapStorageCleanupRunResponse(
  pb: StorageCleanupRunResponse
): StorageCleanupRunResult {
  return {
    bytesFreed: Number(pb.bytesFreed),
    itemsRemoved: pb.itemsRemoved,
    sessionsArchived: pb.sessionsArchived,
    indexRebuilt: pb.indexRebuilt,
    warnings: [...pb.warnings],
  };
}
