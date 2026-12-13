import type { StreamBlock } from "@solir/protocol";

export type TurnBlockRole = "bubble" | "final" | "commentary" | "work" | "keep";

export interface ExplorationRollupItem {
  readonly kind: "exploration_rollup";
  readonly id: string;
  readonly blocks: readonly StreamBlock[];
  readonly readCount: number;
  readonly searchCount: number;
  readonly listCount: number;
  readonly isStreaming: boolean;
}

export interface ActivityBlockItem {
  readonly kind: "block";
  readonly block: StreamBlock;
}

export type ActivityRenderItem = ExplorationRollupItem | ActivityBlockItem;

const EXPLORATION_KINDS = new Set(["read", "list", "search"]);
const KEEP_KINDS = new Set(["a2ui", "approval", "artifact"]);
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

export function isExplorationBlock(block: StreamBlock): boolean {
  if (block.kind !== "tool_call" || isBlockFailed(block)) return false;
  return EXPLORATION_KINDS.has(block.meta?.toolKind ?? "");
}

function classifyNoticeRole(block: StreamBlock): TurnBlockRole {
  if (block.meta?.isError || block.meta?.toolKind === "compaction") return "keep";
  return "work";
}

function classifyTextRole(block: StreamBlock): TurnBlockRole {
  if (block.meta?.phase === "commentary") return "commentary";
  return "final";
}

export function classifyBlockRole(block: StreamBlock): TurnBlockRole {
  if (block.role === "user") return "bubble";
  if (KEEP_KINDS.has(block.kind)) return "keep";
  if (block.kind === "notice") return classifyNoticeRole(block);
  if (isBlockFailed(block)) return "keep";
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

export function countExplorations(workBlocks: readonly StreamBlock[]) {
  let readCount = 0;
  let searchCount = 0;
  let listCount = 0;
  for (const blk of workBlocks) {
    if (!isExplorationBlock(blk)) continue;
    const kind = blk.meta?.toolKind;
    if (kind === "read") readCount += 1;
    if (kind === "search") searchCount += 1;
    if (kind === "list") listCount += 1;
  }
  return { readCount, searchCount, listCount };
}

function rollupExplorationRun(run: readonly StreamBlock[]): ExplorationRollupItem {
  const counts = countExplorations(run);
  return {
    kind: "exploration_rollup",
    id: `explore-${run[0]?.id ?? "empty"}`,
    blocks: run,
    readCount: counts.readCount,
    searchCount: counts.searchCount,
    listCount: counts.listCount,
    isStreaming: run.some((blk) => Boolean(blk.streaming)),
  };
}

export function collapseExplorations(
  workBlocks: readonly StreamBlock[]
): readonly ActivityRenderItem[] {
  const items: ActivityRenderItem[] = [];
  let run: StreamBlock[] = [];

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
