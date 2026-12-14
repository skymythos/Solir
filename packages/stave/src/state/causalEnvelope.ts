import type { EventEnvelope, StreamBlock } from "@solir/protocol";
import { upsertSessionBlockDescriptor } from "./blockDescriptors";
import type { StaveState } from "./types";

export const MAX_STATE_PAYLOAD_BYTES = 64 * 1024;

export function assertInv08StateSafety(block: StreamBlock): void {
  const bytes = new TextEncoder().encode(block.content).byteLength;
  if (bytes > MAX_STATE_PAYLOAD_BYTES) {
    throw new Error(
      `INV-08 violation: StreamBlock ${block.id} content (${bytes}B) exceeds 64KB limit. Offload to solir:// attachment handle.`
    );
  }
}

interface ParsedBlockEnvelopePayload {
  readonly content?: string;
  readonly delta: string;
  readonly role: "user" | "assistant";
  readonly title?: string;
  readonly cli?: string;
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return undefined;
}

function parseBlockEnvelopePayload(payload: EventEnvelope["payload"]): ParsedBlockEnvelopePayload {
  let role: "user" | "assistant" = "assistant";
  if (payload?.role === "user") role = "user";
  return {
    content: readOptionalString(payload?.content),
    delta: readOptionalString(payload?.delta) ?? "",
    role,
    title: readOptionalString(payload?.title),
    cli: readOptionalString(payload?.cli),
  };
}

function resolveBlockContent(
  existing: StreamBlock | undefined,
  parsed: ParsedBlockEnvelopePayload
): string {
  if (parsed.content !== undefined) return parsed.content;
  if (existing) return `${existing.content}${parsed.delta}`;
  return parsed.delta;
}

function buildUpdatedBlock(
  existing: StreamBlock | undefined,
  env: EventEnvelope,
  blockId: string,
  parsed: ParsedBlockEnvelopePayload
): StreamBlock {
  const content = resolveBlockContent(existing, parsed);
  const streaming = env.type === "block.delta";
  if (existing) {
    return { ...existing, content, streaming };
  }
  return {
    id: blockId,
    sessionId: env.sessionId,
    role: parsed.role,
    kind: env.blockKind ?? "text",
    title: parsed.title,
    content,
    cli: parsed.cli,
    streaming,
    createdAt: env.createdAt,
  };
}

function withIdempotencyKey(
  keys: Readonly<Record<string, true>>,
  idempotencyKey: string | undefined
): Readonly<Record<string, true>> {
  if (!idempotencyKey) return keys;
  return { ...keys, [idempotencyKey]: true as const };
}

function appendUniqueId(ids: readonly string[], id: string): readonly string[] {
  if (ids.includes(id)) return ids;
  return [...ids, id];
}

function isStaleOrDuplicateEnvelope(state: StaveState, env: EventEnvelope): boolean {
  const prevEpoch = state.lastEpochBySession[env.sessionId] ?? 0;
  if (env.epoch < prevEpoch) return true;
  const currentLastSeq = state.lastSeqBySession[env.sessionId] ?? 0;
  if (env.epoch === prevEpoch && env.seq <= currentLastSeq) return true;
  return Boolean(env.idempotencyKey && state.processedIdempotencyKeys[env.idempotencyKey]);
}

function withSessionBlockId(
  blockIdsBySession: StaveState["blockIdsBySession"],
  sessionId: string,
  blockId: string
): StaveState["blockIdsBySession"] {
  const sessionBlocks = blockIdsBySession[sessionId] ?? [];
  const nextSessionBlocks = appendUniqueId(sessionBlocks, blockId);
  if (nextSessionBlocks === sessionBlocks) return blockIdsBySession;
  return { ...blockIdsBySession, [sessionId]: nextSessionBlocks };
}

export function applyCausalEnvelope(state: StaveState, env: EventEnvelope): StaveState {
  if (isStaleOrDuplicateEnvelope(state, env)) return state;

  const nextLastEpoch = { ...state.lastEpochBySession, [env.sessionId]: env.epoch };
  const nextLastSeq = { ...state.lastSeqBySession, [env.sessionId]: env.seq };
  const nextKeys = withIdempotencyKey(state.processedIdempotencyKeys, env.idempotencyKey);

  if (!env.blockId) {
    return {
      ...state,
      lastEpochBySession: nextLastEpoch,
      lastSeqBySession: nextLastSeq,
      processedIdempotencyKeys: nextKeys,
    };
  }

  const parsedPayload = parseBlockEnvelopePayload(env.payload);
  const updatedBlock = buildUpdatedBlock(
    state.blocksById[env.blockId],
    env,
    env.blockId,
    parsedPayload
  );
  assertInv08StateSafety(updatedBlock);

  return {
    ...state,
    lastEpochBySession: nextLastEpoch,
    lastSeqBySession: nextLastSeq,
    processedIdempotencyKeys: nextKeys,
    blocksById: { ...state.blocksById, [env.blockId]: updatedBlock },
    blockIdsBySession: withSessionBlockId(state.blockIdsBySession, env.sessionId, env.blockId),
    blockDescriptorsBySession: upsertSessionBlockDescriptor(
      state.blockDescriptorsBySession,
      env.sessionId,
      updatedBlock
    ),
  };
}
