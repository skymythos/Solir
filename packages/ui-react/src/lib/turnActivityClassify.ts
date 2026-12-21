import type { BlockStructuralDescriptor, StreamBlock } from "@solir/protocol";

export type TurnBlockRole = "bubble" | "final" | "commentary" | "work" | "keep";

export interface ExplorationRollupItem {
  readonly kind: "exploration_rollup";
  readonly id: string;
  readonly blocks: readonly BlockStructuralDescriptor[];
  readonly readCount: number;
  readonly searchCount: number;
  readonly listCount: number;
  readonly isStreaming: boolean;
}

export interface ActivityBlockItem {
  readonly kind: "block";
  readonly block: BlockStructuralDescriptor;
}

export type ActivityRenderItem = ExplorationRollupItem | ActivityBlockItem;

const EXPLORATION_KINDS = new Set(["read", "list", "search"]);
const KEEP_KINDS = new Set(["a2ui", "approval", "artifact", "diff"]);
const FAILED_TOOL_STATUSES = new Set(["failed", "declined"]);

function hasNonZeroExit(meta: StreamBlock["meta"]): boolean {
  if (!meta?.hasExitCode) return false;
  return (meta.exitCode ?? 0) !== 0;
}

export function isBlockFailed(block: StreamBlock): boolean {
  const meta = block.meta;
  if (!meta) return false;
  if (meta.isError || meta.status === "rejected") return true;
  if (meta.toolStatus && FAILED_TOOL_STATUSES.has(meta.toolStatus)) return true;
  return hasNonZeroExit(meta);
}

export function isDescriptorFailed(block: BlockStructuralDescriptor): boolean {
  if (block.isError || block.status === "rejected") return true;
  if (block.toolStatus && FAILED_TOOL_STATUSES.has(block.toolStatus)) return true;
  if (block.hasExitCode) {
    return (block.exitCode ?? 0) !== 0;
  }
  return false;
}

export function isExplorationBlock(block: BlockStructuralDescriptor): boolean {
  if (block.kind !== "tool_call" || isDescriptorFailed(block)) return false;
  return EXPLORATION_KINDS.has(block.toolKind ?? "");
}

function classifyNoticeRole(block: BlockStructuralDescriptor): TurnBlockRole {
  if (
    block.id.startsWith("blk-notice-merged-") ||
    block.id.startsWith("blk-notice-no-check-") ||
    block.id.startsWith("blk-notice-quality-") ||
    block.id.startsWith("blk-notice-run-repair-")
  )
    return "keep";
  if (block.isError || block.toolKind === "compaction") return "keep";
  return "work";
}

function classifyTextRole(block: BlockStructuralDescriptor): TurnBlockRole {
  if (block.phase === "commentary") return "commentary";
  return "final";
}

export function classifyBlockRole(block: BlockStructuralDescriptor): TurnBlockRole {
  if (block.role === "user") return "bubble";
  if (KEEP_KINDS.has(block.kind)) return "keep";
  if (block.kind === "notice") return classifyNoticeRole(block);
  if (isDescriptorFailed(block)) return "keep";
  if (block.kind === "text") return classifyTextRole(block);
  return "work";
}

export function formatShortDuration(durationMs: number): string {
  if (durationMs <= 0) return "";
  if (durationMs < 1000) return `${Math.max(1, Math.round(durationMs))}ms`;
  const totalSec = Math.round(durationMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (secs === 0) return `${mins}m`;
  return `${mins}m ${secs}s`;
}

export function countExplorations(workBlocks: readonly BlockStructuralDescriptor[]) {
  let readCount = 0;
  let searchCount = 0;
  let listCount = 0;
  for (const blk of workBlocks) {
    if (!isExplorationBlock(blk)) continue;
    const kind = blk.toolKind;
    if (kind === "read") readCount += 1;
    if (kind === "search") searchCount += 1;
    if (kind === "list") listCount += 1;
  }
  return { readCount, searchCount, listCount };
}

function rollupExplorationRun(run: readonly BlockStructuralDescriptor[]): ExplorationRollupItem {
  const counts = countExplorations(run);
  return {
    kind: "exploration_rollup",
    id: `explore-${run[0]?.id ?? "empty"}`,
    blocks: run,
    readCount: counts.readCount,
    searchCount: counts.searchCount,
    listCount: counts.listCount,
    isStreaming: run.some((blk) => blk.streaming),
  };
}

export function collapseExplorations(
  workBlocks: readonly BlockStructuralDescriptor[]
): readonly ActivityRenderItem[] {
  const items: ActivityRenderItem[] = [];
  let run: BlockStructuralDescriptor[] = [];

  const flushRun = () => {
    if (run.length === 0) return;
    items.push(rollupExplorationRun(run));
    run = [];
  };

  for (const blk of workBlocks) {
    if (isExplorationBlock(blk)) {
      run.push(blk);
      continue;
    }
    flushRun();
    items.push({ kind: "block", block: blk });
  }
  flushRun();
  return items;
}
