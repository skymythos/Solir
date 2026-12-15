import type { StreamBlock } from "@solir/protocol";
import {
  replaceSessionBlockDescriptor,
  upsertSessionBlockDescriptor,
  type StaveState,
} from "../state/store";

export const OPTIMISTIC_USER_BLOCK_PREFIX = "blk-user-";

export function optimisticUserBlockId(idempotencyKey: string): string {
  return `${OPTIMISTIC_USER_BLOCK_PREFIX}${idempotencyKey}`;
}

function isFallbackOptimisticMatch(
  id: string,
  candidate: StreamBlock | undefined,
  incoming: StreamBlock
): boolean {
  if (!id.startsWith(OPTIMISTIC_USER_BLOCK_PREFIX)) return false;
  if (!candidate || candidate.role !== "user") return false;
  if (candidate.meta?.turnId) return false;
  if (candidate.meta?.idempotencyKey && incoming.meta?.idempotencyKey) return false;
  return candidate.content === incoming.content;
}

export function findOptimisticUserBlockMatch(
  existingIds: readonly string[],
  blocksById: Readonly<Record<string, StreamBlock>>,
  incoming: StreamBlock
): string | undefined {
  if (incoming.role !== "user") return undefined;
  if (existingIds.includes(incoming.id)) return undefined;
  const key = incoming.meta?.idempotencyKey;
  if (key) {
    const exactId = optimisticUserBlockId(key);
    if (existingIds.includes(exactId)) return exactId;
  }
  return existingIds.find((id) => isFallbackOptimisticMatch(id, blocksById[id], incoming));
}

export function mergeReconciledUserBlock(
  optimistic: StreamBlock | undefined,
  authoritative: StreamBlock
): StreamBlock {
  if (!optimistic) return authoritative;
  const optAttachments = optimistic.meta?.attachments;
  const hasServerAttachments = Boolean(authoritative.meta?.attachments?.length);
  if (!optAttachments || optAttachments.length === 0 || hasServerAttachments) {
    return authoritative;
  }
  return {
    ...authoritative,
    meta: {
      ...authoritative.meta,
      attachments: optAttachments,
    },
  };
}

export function replaceBlockIdInList(
  ids: readonly string[],
  oldId: string,
  newId: string
): readonly string[] {
  const idx = ids.indexOf(oldId);
  if (idx < 0) return ids;
  const next = ids.slice();
  next[idx] = newId;
  return next;
}

export function commitCompletedBlock(
  state: StaveState,
  existing: readonly string[],
  baseBlock: StreamBlock,
  optimisticId: string | undefined
): Pick<StaveState, "blocksById" | "blockIdsBySession" | "blockDescriptorsBySession"> {
  if (!optimisticId) {
    let nextIds = existing;
    if (!existing.includes(baseBlock.id)) {
      nextIds = [...existing, baseBlock.id];
    }
    return {
      blocksById: { ...state.blocksById, [baseBlock.id]: baseBlock },
      blockIdsBySession: { ...state.blockIdsBySession, [baseBlock.sessionId]: nextIds },
      blockDescriptorsBySession: upsertSessionBlockDescriptor(
        state.blockDescriptorsBySession,
        baseBlock.sessionId,
        baseBlock
      ),
    };
  }
  const completedBlock = mergeReconciledUserBlock(state.blocksById[optimisticId], baseBlock);
  const nextBlocksById: Record<string, StreamBlock> = { ...state.blocksById };
  delete nextBlocksById[optimisticId];
  nextBlocksById[completedBlock.id] = completedBlock;
  return {
    blocksById: nextBlocksById,
    blockIdsBySession: {
      ...state.blockIdsBySession,
      [completedBlock.sessionId]: replaceBlockIdInList(existing, optimisticId, completedBlock.id),
    },
    blockDescriptorsBySession: replaceSessionBlockDescriptor(
      state.blockDescriptorsBySession,
      completedBlock.sessionId,
      optimisticId,
      completedBlock
    ),
  };
}

export function collectReconciledOptimisticIds(
  existingIds: readonly string[],
  blocksById: Readonly<Record<string, StreamBlock>>,
  incoming: readonly StreamBlock[]
): ReadonlyMap<string, StreamBlock> {
  const matched = new Map<string, StreamBlock>();
  const claimed = new Set<string>();
  for (const block of incoming) {
    if (block.role !== "user") continue;
    const remainingIds = existingIds.filter((id) => !claimed.has(id));
    const matchId = findOptimisticUserBlockMatch(remainingIds, blocksById, block);
    if (!matchId) continue;
    claimed.add(matchId);
    matched.set(matchId, block);
  }
  return matched;
}
