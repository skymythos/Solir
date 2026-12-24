import type { BlockStructuralDescriptor, StreamBlock, StreamBlockMeta } from "@solir/protocol";

export interface StaveBlockStoreState {
  readonly blockIdsBySession: Readonly<Record<string, readonly string[]>>;
  readonly blockDescriptorsBySession: Readonly<
    Record<string, readonly BlockStructuralDescriptor[]>
  >;
  readonly blocksById: Readonly<Record<string, StreamBlock>>;
}

const EMPTY_META: StreamBlockMeta = Object.freeze({});

const DESCRIPTOR_KEYS: readonly (keyof BlockStructuralDescriptor)[] = [
  "id",
  "role",
  "kind",
  "title",
  "phase",
  "turnId",
  "toolKind",
  "toolStatus",
  "streaming",
  "filePath",
  "isError",
  "command",
  "durationMs",
  "added",
  "deleted",
  "status",
  "exitCode",
  "hasExitCode",
  "eventSeq",
  "createdAt",
];

export function toBlockStructuralDescriptor(block: StreamBlock): BlockStructuralDescriptor {
  const meta = block.meta ?? EMPTY_META;
  return {
    eventSeq: meta.eventSeq,
    id: block.id,
    role: block.role,
    kind: block.kind,
    title: block.title,
    phase: meta.phase,
    turnId: meta.turnId,
    toolKind: meta.toolKind,
    toolStatus: meta.toolStatus,
    streaming: Boolean(block.streaming),
    filePath: meta.filePath,
    isError: Boolean(meta.isError),
    command: meta.command,
    durationMs: meta.durationMs,
    added: meta.added,
    deleted: meta.deleted,
    status: meta.status,
    exitCode: meta.exitCode,
    hasExitCode: meta.hasExitCode,
    createdAt: block.createdAt,
  };
}

export function areBlockDescriptorsEqual(
  a: BlockStructuralDescriptor,
  b: BlockStructuralDescriptor
): boolean {
  if (a === b) return true;
  for (const key of DESCRIPTOR_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function buildSessionBlockDescriptors(
  blocks: readonly StreamBlock[]
): readonly BlockStructuralDescriptor[] {
  return blocks.map(toBlockStructuralDescriptor);
}

export function upsertSessionBlockDescriptor(
  map: Readonly<Record<string, readonly BlockStructuralDescriptor[]>>,
  sessionId: string,
  block: StreamBlock
): Readonly<Record<string, readonly BlockStructuralDescriptor[]>> {
  const nextDesc = toBlockStructuralDescriptor(block);
  const existing = map[sessionId];
  if (!existing) {
    return { ...map, [sessionId]: [nextDesc] };
  }
  const idx = existing.findIndex((item) => item.id === block.id);
  if (idx < 0) {
    return { ...map, [sessionId]: [...existing, nextDesc] };
  }
  const prev = existing[idx];
  if (prev && areBlockDescriptorsEqual(prev, nextDesc)) {
    return map;
  }
  const updated = existing.slice();
  updated[idx] = nextDesc;
  return { ...map, [sessionId]: updated };
}

export function replaceSessionBlockDescriptor(
  map: Readonly<Record<string, readonly BlockStructuralDescriptor[]>>,
  sessionId: string,
  oldId: string,
  block: StreamBlock
): Readonly<Record<string, readonly BlockStructuralDescriptor[]>> {
  const existing = map[sessionId];
  if (!existing) {
    return upsertSessionBlockDescriptor(map, sessionId, block);
  }
  const idx = existing.findIndex((item) => item.id === oldId);
  if (idx < 0) {
    return upsertSessionBlockDescriptor(map, sessionId, block);
  }
  const updated = existing.slice();
  updated[idx] = toBlockStructuralDescriptor(block);
  return { ...map, [sessionId]: updated };
}

function sameDescriptorList(
  prev: readonly BlockStructuralDescriptor[] | undefined,
  next: readonly BlockStructuralDescriptor[]
): boolean {
  if (!prev || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const left = prev[i];
    const right = next[i];
    if (!left || !right || !areBlockDescriptorsEqual(left, right)) return false;
  }
  return true;
}

export function rebuildSessionBlockDescriptors(
  map: Readonly<Record<string, readonly BlockStructuralDescriptor[]>>,
  sessionId: string,
  orderedIds: readonly string[],
  blocksById: Readonly<Record<string, StreamBlock>>
): Readonly<Record<string, readonly BlockStructuralDescriptor[]>> {
  const nextList: BlockStructuralDescriptor[] = [];
  for (const id of orderedIds) {
    const blk = blocksById[id];
    if (blk) nextList.push(toBlockStructuralDescriptor(blk));
  }
  if (sameDescriptorList(map[sessionId], nextList)) {
    return map;
  }
  return { ...map, [sessionId]: nextList };
}
