import type { BlockStructuralDescriptor, ConversationDetailMode } from "@solir/protocol";
import {
  classifyBlockRole,
  collapseExplorations,
  countExplorations,
  formatShortDuration,
  isBlockFailed,
  isDescriptorFailed,
  isExplorationBlock,
  type ActivityBlockItem,
  type ActivityRenderItem,
  type ExplorationRollupItem,
  type TurnBlockRole,
} from "./turnActivityClassify";

export {
  classifyBlockRole,
  formatShortDuration,
  isBlockFailed,
  isDescriptorFailed,
  isExplorationBlock,
  type ActivityBlockItem,
  type ActivityRenderItem,
  type ExplorationRollupItem,
  type TurnBlockRole,
};

export interface TurnActivityGroupNode {
  readonly kind: "activity_group";
  readonly id: string;
  readonly turnId: string;
  readonly items: readonly ActivityRenderItem[];
  readonly rawBlockIds: readonly string[];
  readonly totalSteps: number;
  readonly readCount: number;
  readonly searchCount: number;
  readonly listCount: number;
  readonly durationMs: number;
  readonly isActive: boolean;
  readonly autoFolded: boolean;
}

export interface StandaloneBlockNode {
  readonly kind: "block";
  readonly blockId: string;
  readonly role: TurnBlockRole;
}

export type ConversationDisplayNode = TurnActivityGroupNode | StandaloneBlockNode;

function startsNewTurn(
  blk: BlockStructuralDescriptor,
  currentLen: number,
  currentTurnId: string
): boolean {
  if (currentLen === 0) return false;
  if (blk.role === "user") return true;
  const blkTurnId = blk.turnId ?? "";
  return Boolean(blkTurnId) && Boolean(currentTurnId) && blkTurnId !== currentTurnId;
}

function splitIntoTurns(
  blocks: readonly BlockStructuralDescriptor[]
): readonly (readonly BlockStructuralDescriptor[])[] {
  const turns: BlockStructuralDescriptor[][] = [];
  let current: BlockStructuralDescriptor[] = [];
  let currentTurnId = "";

  for (const blk of blocks) {
    if (startsNewTurn(blk, current.length, currentTurnId)) {
      turns.push(current);
      current = [];
      currentTurnId = "";
    }
    current.push(blk);
    if (blk.turnId) currentTurnId = blk.turnId;
  }
  if (current.length > 0) turns.push(current);
  return turns;
}

function resolveTurnRoles(
  turnBlocks: readonly BlockStructuralDescriptor[]
): readonly TurnBlockRole[] {
  const roles = turnBlocks.map(classifyBlockRole);
  let lastWorkIdx = -1;
  for (let i = 0; i < roles.length; i += 1) {
    if (roles[i] === "work") lastWorkIdx = i;
  }
  if (lastWorkIdx < 0) return roles;
  return roles.map((role, idx) => {
    const blk = turnBlocks[idx];
    if (role === "final" && idx < lastWorkIdx && blk?.phase !== "final_answer") {
      return "commentary";
    }
    return role;
  });
}

function timestampSpanMs(workBlocks: readonly BlockStructuralDescriptor[]): number {
  const firstMs = Date.parse(workBlocks[0]?.createdAt ?? "");
  const lastMs = Date.parse(workBlocks[workBlocks.length - 1]?.createdAt ?? "");
  if (Number.isFinite(firstMs) && Number.isFinite(lastMs) && lastMs > firstMs) {
    return lastMs - firstMs;
  }
  return 0;
}

function computeGroupDurationMs(
  turnId: string,
  workBlocks: readonly BlockStructuralDescriptor[],
  turnDurationMsByTurnId: Readonly<Record<string, number>>
): number {
  const recorded = turnDurationMsByTurnId[turnId];
  if (recorded && recorded > 0) return recorded;
  let summed = 0;
  for (const blk of workBlocks) {
    summed += blk.durationMs ?? 0;
  }
  if (summed > 0) return summed;
  return timestampSpanMs(workBlocks);
}

function shouldUnwrapSingleWorkItem(
  workBlocks: readonly BlockStructuralDescriptor[],
  detailMode: ConversationDetailMode,
  hasFinalAfter: boolean,
  isActive: boolean
): boolean {
  if (detailMode !== "STEPS_COMMANDS" || hasFinalAfter || !isActive || workBlocks.length !== 1) {
    return false;
  }
  const sole = workBlocks[0];
  if (!sole) return false;
  if (sole.kind === "diff") return true;
  return sole.kind === "tool_call" && !isExplorationBlock(sole);
}

interface TurnGroupContext {
  readonly turnId: string;
  readonly detailMode: ConversationDetailMode;
  readonly isLastTurn: boolean;
  readonly isSessionStreaming: boolean;
  readonly hasFinalInTurn: boolean;
  readonly turnDurationMsByTurnId: Readonly<Record<string, number>>;
}

function isWorkGroupActive(
  pending: readonly BlockStructuralDescriptor[],
  ctx: TurnGroupContext
): boolean {
  if (pending.some((b) => b.streaming)) return true;
  return ctx.isLastTurn && ctx.isSessionStreaming && !ctx.hasFinalInTurn;
}

function flushPendingWorkGroup(
  pending: readonly BlockStructuralDescriptor[],
  hasFinalAfter: boolean,
  ctx: TurnGroupContext,
  out: ConversationDisplayNode[]
): void {
  const firstBlock = pending[0];
  if (!firstBlock) return;
  const isActive = isWorkGroupActive(pending, ctx);
  if (shouldUnwrapSingleWorkItem(pending, ctx.detailMode, hasFinalAfter, isActive)) {
    out.push({ kind: "block", blockId: firstBlock.id, role: "work" });
    return;
  }
  const counts = countExplorations(pending);
  out.push({
    kind: "activity_group",
    id: `activity-${firstBlock.id}`,
    turnId: ctx.turnId,
    items: collapseExplorations(pending),
    rawBlockIds: pending.map((b) => b.id),
    totalSteps: pending.length,
    readCount: counts.readCount,
    searchCount: counts.searchCount,
    listCount: counts.listCount,
    durationMs: computeGroupDurationMs(ctx.turnId, pending, ctx.turnDurationMsByTurnId),
    isActive,
    autoFolded: !isActive && (hasFinalAfter || !ctx.isLastTurn || !ctx.isSessionStreaming),
  });
}

function resolveTurnId(turnBlocks: readonly BlockStructuralDescriptor[], turnIdx: number): string {
  const tagged = turnBlocks.find((b) => Boolean(b.turnId))?.turnId;
  if (tagged) return tagged;
  return `turn-${turnIdx}-${turnBlocks[0]?.id ?? "0"}`;
}

function appendTurnDisplayNodes(
  turnBlocks: readonly BlockStructuralDescriptor[],
  ctx: TurnGroupContext,
  out: ConversationDisplayNode[]
): void {
  const roles = resolveTurnRoles(turnBlocks);
  let pendingWork: BlockStructuralDescriptor[] = [];

  for (let i = 0; i < turnBlocks.length; i += 1) {
    const blk = turnBlocks[i];
    const role = roles[i];
    if (!blk || !role) continue;
    if (role === "work" || role === "commentary") {
      pendingWork.push(blk);
      continue;
    }
    const hasFinalAfter = role === "final" || roles.slice(i + 1).includes("final");
    flushPendingWorkGroup(pendingWork, hasFinalAfter, ctx, out);
    pendingWork = [];
    out.push({ kind: "block", blockId: blk.id, role });
  }
  flushPendingWorkGroup(pendingWork, false, ctx, out);
}

export function buildConversationDisplayNodes(
  blocks: readonly BlockStructuralDescriptor[],
  detailMode: ConversationDetailMode,
  isSessionStreaming: boolean,
  turnDurationMsByTurnId: Readonly<Record<string, number>>
): readonly ConversationDisplayNode[] {
  const turns = splitIntoTurns(blocks);
  const out: ConversationDisplayNode[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turnBlocks = turns[i];
    if (!turnBlocks) continue;
    const roles = resolveTurnRoles(turnBlocks);
    appendTurnDisplayNodes(
      turnBlocks,
      {
        turnId: resolveTurnId(turnBlocks, i),
        detailMode,
        isLastTurn: i === turns.length - 1,
        isSessionStreaming,
        hasFinalInTurn: roles.includes("final"),
        turnDurationMsByTurnId,
      },
      out
    );
  }
  return out;
}
