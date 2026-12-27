import type { StreamBlock } from "@solir/protocol";
import {
  replaceSessionBlockDescriptor,
  upsertSessionBlockDescriptor,
} from "../state/blockDescriptors";
import type { StaveState } from "../state/types";

export function optimisticUserBlockId(idempotencyKey: string): string {
  return `blk-user-${idempotencyKey}`;
}

export function reconcileUserBlock(
  blocks: Readonly<Record<string, StreamBlock>>,
  block: StreamBlock
): { block: StreamBlock; optimisticId?: string } {
  const key = block.meta?.idempotencyKey;
  if (block.role !== "user" || !key) return { block };
  const optimisticId = optimisticUserBlockId(key);
  const pending = blocks[optimisticId];
  if (block.id === optimisticId || pending?.sessionId !== block.sessionId) return { block };
  return { optimisticId, block };
}

function replaceBlockIdInList(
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
  const nextBlocksById: Record<string, StreamBlock> = { ...state.blocksById };
  delete nextBlocksById[optimisticId];
  nextBlocksById[baseBlock.id] = baseBlock;
  return {
    blocksById: nextBlocksById,
    blockIdsBySession: {
      ...state.blockIdsBySession,
      [baseBlock.sessionId]: replaceBlockIdInList(existing, optimisticId, baseBlock.id),
    },
    blockDescriptorsBySession: replaceSessionBlockDescriptor(
      state.blockDescriptorsBySession,
      baseBlock.sessionId,
      optimisticId,
      baseBlock
    ),
  };
}
