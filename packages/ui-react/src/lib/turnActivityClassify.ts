import type { TranslateFn } from "../i18n";
import { resolveCommandHeadline, resolveOutputText, unwrapShellCommand } from "./formatToolContent";
import { turnPhase } from "@solir/protocol";
import { millis } from "./units";
import type {
  BlockStructuralDescriptor,
  ConversationDetailMode,
  StreamBlock,
} from "@solir/protocol";

const secondsPerMinute = 60;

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

export interface ToolRollupItem {
  readonly kind: "tool_rollup";
  readonly family: "web_search" | "mcp" | "command";
  readonly name: string;
  readonly id: string;
  readonly blocks: readonly BlockStructuralDescriptor[];
  readonly isStreaming: boolean;
}
export type ActivityRenderItem = ExplorationRollupItem | ActivityBlockItem | ToolRollupItem;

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

const SEARCH_PROGRAM = /^(?:[\w./-]+\/)?(?:rg|grep|egrep|fgrep|git\s+grep)\s+[^;&|$<>\x60\n]+$/u;
const ACCESS_FAILURE =
  /permission denied|operation not permitted|access (?:is )?denied|sandbox.{0,40}(?:denied|blocked)|not authorized/iu;

function failedCommand(block: StreamBlock) {
  if (block.streaming || !isBlockFailed(block)) return;
  const meta = block.meta;
  if (!meta?.command || !meta.toolKind || (meta.exitCode ?? 0) < 0) return;
  if (meta.toolKind === "command" || EXPLORATION_KINDS.has(meta.toolKind)) return meta;
}

function emptySearch(meta: NonNullable<StreamBlock["meta"]>, content: string) {
  return (
    meta.toolKind === "search" &&
    meta.exitCode === 1 &&
    !content.trim() &&
    SEARCH_PROGRAM.test(unwrapShellCommand(meta.command ?? ""))
  );
}

export function commandIssue(block: StreamBlock | undefined) {
  if (block?.kind !== "tool_call") return;
  const meta = failedCommand(block);
  if (!meta) return;
  if (meta.toolStatus === "declined") return "declined";
  if (meta.status === "rejected") return "declined";
  if (meta.approvalId || ACCESS_FAILURE.test(block.content)) return "blocked";
  if (!hasNonZeroExit(meta)) return;
  if (emptySearch(meta, block.content)) return "empty";
  return "failed";
}

function isDescriptorFailed(block: BlockStructuralDescriptor): boolean {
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
  if (block.phase === turnPhase.commentary) return "commentary";
  return "final";
}

export function classifyBlockRole(block: BlockStructuralDescriptor): TurnBlockRole {
  if (block.role === "user") return "bubble";
  if (
    KEEP_KINDS.has(block.kind) ||
    block.toolKind === "mcp_app" ||
    block.toolKind === "image_generation"
  )
    return "keep";
  if (block.kind === "notice") return classifyNoticeRole(block);
  if (isDescriptorFailed(block)) return "keep";
  if (block.kind === "text") return classifyTextRole(block);
  return "work";
}

export function formatShortDuration(durationMs: number): string {
  if (durationMs <= 0) return "";
  if (durationMs < millis.second) return `${Math.max(1, Math.round(durationMs))}ms`;
  const totalSec = Math.round(durationMs / millis.second);
  if (totalSec < secondsPerMinute) return `${totalSec}s`;
  const mins = Math.floor(totalSec / secondsPerMinute);
  const secs = totalSec % secondsPerMinute;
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

function toolGroup(block: BlockStructuralDescriptor) {
  if (block.kind !== "tool_call" || isDescriptorFailed(block) || block.toolStatus === "proposed")
    return;
  if (isExplorationBlock(block)) return { family: "explore", name: "" } as const;
  const family = block.toolKind;
  if (family === "mcp") return { family, name: block.title?.split("/")[0] || "MCP" } as const;
  if (family === "web_search" || family === "command") return { family, name: "" } as const;
  return;
}

function appendGroup(items: ActivityRenderItem[], blocks: BlockStructuralDescriptor[]) {
  const first = blocks[0];
  if (!first) return;
  const group = toolGroup(first);
  if (group?.family === "explore") {
    items.push(rollupExplorationRun(blocks));
    return;
  }
  if (!group || blocks.length === 1) {
    items.push({ kind: "block", block: first });
    return;
  }
  items.push({
    kind: "tool_rollup",
    ...group,
    id: `tool-${first.id}`,
    blocks,
    isStreaming: blocks.some((b) => b.streaming),
  });
}
export function groupActivity(
  workBlocks: readonly BlockStructuralDescriptor[]
): readonly ActivityRenderItem[] {
  const items: ActivityRenderItem[] = [];
  let run: BlockStructuralDescriptor[] = [];
  let last: ReturnType<typeof toolGroup>;
  for (const block of workBlocks) {
    const next = toolGroup(block);
    if (!next || next.family !== last?.family || next.name !== last.name) {
      appendGroup(items, run);
      run = [];
    }
    run.push(block);
    last = next;
  }
  appendGroup(items, run);
  return items;
}

function resolveDefaultExpanded(
  detailMode: ConversationDetailMode,
  isRunning: boolean,
  isError: boolean,
  hasOutput: boolean
): boolean {
  if (isError) return true;
  if (!hasOutput) return false;
  return isRunning && detailMode === "STEPS_COMMANDS";
}

function commandLabel(
  block: StreamBlock,
  issue: ReturnType<typeof commandIssue>,
  isError: boolean,
  t: TranslateFn
) {
  if (issue === "empty") return t("activity.noMatches");
  if (issue === "declined") return t("decision.rejected");
  if (issue === "failed") return t("stream.exitCode", { code: block.meta?.exitCode ?? 0 });
  if (isError) return t("stream.toolFailed");
  return "";
}

function terminalStatus(block: StreamBlock, inActivity: boolean, t: TranslateFn) {
  const issue = commandIssue(block);
  const empty = issue === "empty";
  const isError = !empty && isBlockFailed(block);
  const prominent = isError && !(inActivity && issue === "failed");
  return { isError, empty, prominent, label: commandLabel(block, issue, isError, t) };
}

export function buildTerminalViewModel(
  block: StreamBlock,
  detailMode: ConversationDetailMode,
  inActivity: boolean,
  t: TranslateFn
) {
  const isRunning = Boolean(block.streaming);
  const status = terminalStatus(block, inActivity, t);
  const output = resolveOutputText(block).trim();
  const commandText = block.meta?.command?.trim() ?? "";
  const canExpand = Boolean(output) || Boolean(commandText);
  return {
    isRunning,
    ...status,
    output,
    commandText,
    headline: resolveCommandHeadline(block, detailMode, status.isError, t),
    durationText: formatShortDuration(block.meta?.durationMs ?? 0),
    defaultExpanded:
      canExpand && resolveDefaultExpanded(detailMode, isRunning, status.prominent, Boolean(output)),
    canExpand,
  };
}
