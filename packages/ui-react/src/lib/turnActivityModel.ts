import { turnPhase, turnStatus, type StreamBlock } from "@solir/protocol";
import type { BlockStructuralDescriptor, ConversationDetailMode } from "@solir/protocol";
import {
  classifyBlockRole,
  commandIssue,
  groupActivity,
  countExplorations,
  formatShortDuration,
  isBlockFailed,
  isExplorationBlock,
  type ActivityRenderItem,
  type ExplorationRollupItem,
  type TurnBlockRole,
} from "./turnActivityClassify";

export { formatShortDuration, isBlockFailed, type ActivityRenderItem, type ExplorationRollupItem };

export interface TurnActivityGroupNode {
  readonly kind: "activity_group";
  readonly id: string;
  readonly turnId: string;
  readonly items: readonly ActivityRenderItem[];
  readonly rawBlockIds: readonly string[];
  readonly failedCount: number;
  readonly emptySearch: boolean;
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
  if (blk.role === "user") return !blk.turnId || blk.turnId !== currentTurnId;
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

interface DisplayContext {
  readonly turnDurationMsByTurnId?: Readonly<Record<string, number>>;
  readonly blocksById?: Readonly<Record<string, StreamBlock>>;
  readonly latestRun?: { readonly runId: string; readonly status: string };
}

type CommandSteps = ReadonlyMap<string, "failed" | "empty">;

function compactBefore(
  blocks: readonly BlockStructuralDescriptor[],
  status: string | undefined,
  active: boolean
) {
  if (status && status !== turnStatus.done && status !== turnStatus.running) return 0;
  if (active && status !== turnStatus.done) return blocks.length;
  const final = blocks.findLastIndex(
    (b) => b.phase === turnPhase.finalAnswer && !b.streaming && !b.isError
  );
  if (final < 0) return 0;
  return blocks.findLastIndex(
    (b, index) =>
      index < final &&
      b.kind === "tool_call" &&
      !b.streaming &&
      !b.isError &&
      b.hasExitCode &&
      b.exitCode === 0
  );
}

function commandLimit(
  blocks: readonly BlockStructuralDescriptor[],
  run: DisplayContext["latestRun"],
  turnId: string,
  active: boolean
) {
  if (run && run.runId !== turnId) return compactBefore(blocks, undefined, false);
  return compactBefore(blocks, run?.status, active);
}

function commandSteps(
  blocks: readonly BlockStructuralDescriptor[],
  context: DisplayContext,
  turnId: string,
  active: boolean
): CommandSteps {
  const steps = new Map<string, "failed" | "empty">();
  if (!context.blocksById) return steps;
  const run = context.latestRun;
  const limit = commandLimit(blocks, run, turnId, active);
  for (const [index, block] of blocks.entries()) {
    if (!block.exitCode) continue;
    const issue = commandIssue(context.blocksById[block.id]);
    if (issue === "empty") steps.set(block.id, issue);
    if (issue === "failed" && index < limit) steps.set(block.id, issue);
  }
  return steps;
}

function resolveTurnRoles(
  turnBlocks: readonly BlockStructuralDescriptor[],
  steps: CommandSteps
): readonly TurnBlockRole[] {
  const roles = turnBlocks.map((block) => {
    if (steps.has(block.id)) return "work";
    return classifyBlockRole(block);
  });
  let lastWorkIdx = -1;
  for (let i = 0; i < roles.length; i += 1) {
    if (roles[i] === "work") lastWorkIdx = i;
  }
  if (lastWorkIdx < 0) return roles;
  return roles.map((role, idx) => {
    const blk = turnBlocks[idx];
    if (role === "final" && idx < lastWorkIdx && blk?.phase !== turnPhase.finalAnswer) {
      return "commentary";
    }
    return role;
  });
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

  return sole.kind === "tool_call" && !isExplorationBlock(sole);
}

interface TurnGroupContext {
  readonly turnId: string;
  readonly detailMode: ConversationDetailMode;
  readonly isLastTurn: boolean;
  readonly isSessionStreaming: boolean;
  readonly roles: readonly TurnBlockRole[];
  readonly steps: CommandSteps;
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
    items: groupActivity(pending),
    rawBlockIds: pending.map((b) => b.id),
    failedCount: pending.filter((b) => ctx.steps.get(b.id) === "failed").length,
    emptySearch: pending.some((b) => ctx.steps.get(b.id) === "empty"),
    totalSteps: pending.length,
    readCount: counts.readCount,
    searchCount: counts.searchCount,
    listCount: counts.listCount,
    durationMs: ctx.turnDurationMsByTurnId[ctx.turnId] ?? 0,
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
  const { roles } = ctx;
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
  context: DisplayContext
): readonly ConversationDisplayNode[] {
  const turns = splitIntoTurns(blocks);
  const out: ConversationDisplayNode[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turnBlocks = turns[i];
    if (!turnBlocks) continue;
    const turnId = resolveTurnId(turnBlocks, i);
    const isLastTurn = i === turns.length - 1;
    const steps = commandSteps(turnBlocks, context, turnId, isLastTurn && isSessionStreaming);
    const roles = resolveTurnRoles(turnBlocks, steps);
    appendTurnDisplayNodes(
      turnBlocks,
      {
        turnId,
        roles,
        steps,
        detailMode,
        isLastTurn,
        isSessionStreaming,
        hasFinalInTurn: roles.includes("final"),
        turnDurationMsByTurnId: context.turnDurationMsByTurnId ?? {},
      },
      out
    );
  }
  return out;
}
