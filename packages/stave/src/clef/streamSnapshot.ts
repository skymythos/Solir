import {
  PbStreamBlockKind,
  PbStreamBlockRole,
  type BootstrapResponse,
  type PbStreamBlock,
  type StreamBlock,
} from "@solir/protocol";
import { parseBootstrapState } from "./bootstrapMapper";
import { mapStreamBlock } from "./mappers";
import {
  rebuildSessionBlockDescriptors,
  upsertSessionBlockDescriptor,
} from "../state/blockDescriptors";
import { assertInv08StateSafety } from "../state/causalEnvelope";
import type { StaveState } from "../state/types";
import { runOpen, staleRun } from "./runProjection";

export function parseSessionSnapshot(boot: BootstrapResponse, state: StaveState) {
  const parsed = parseBootstrapState(boot);
  if (parsed.daemonEpoch !== state.daemonEpoch || !state.sessions.length) return parsed;
  const current = new Map(state.sessions.map((s) => [s.id, s]));
  const sessions = parsed.sessions.map((s) => {
    const prior = current.get(s.id);
    if (!prior || s.epoch > prior.epoch) return s;
    if (s.epoch < prior.epoch) return prior;
    if (s.latestRun && staleRun(prior.latestRun, s.latestRun))
      return { ...s, latestRun: prior.latestRun };
    return s;
  });
  return { ...parsed, sessions };
}

function openText(raw: PbStreamBlock, runId: string | undefined) {
  if (!raw.id || !raw.streaming || !runId || raw.meta?.turnId !== runId) return false;
  return raw.kind === PbStreamBlockKind.TEXT && raw.role === PbStreamBlockRole.ASSISTANT;
}

function extendsPrefix(raw: PbStreamBlock, previous?: StreamBlock) {
  if (!previous) return true;
  return (
    previous.streaming &&
    previous.sessionId === raw.sessionId &&
    previous.meta?.turnId === raw.meta?.turnId &&
    raw.content.startsWith(previous.content)
  );
}

function retiredText(block: StreamBlock, runs: ReadonlyMap<string, string>) {
  if (!block.streaming || block.kind !== "text" || block.role !== "assistant") return false;
  return block.meta?.turnId && block.meta.turnId !== runs.get(block.sessionId);
}

function retirePrefixes(state: StaveState, runs: ReadonlyMap<string, string>): Partial<StaveState> {
  const retired = Object.values(state.blocksById).filter((block) => retiredText(block, runs));
  if (!retired.length) return {};
  const blocksById = { ...state.blocksById };
  const blockIdsBySession = { ...state.blockIdsBySession };
  const loadedSessionIds = { ...state.loadedSessionIds };
  const historyBySession = { ...state.historyBySession };
  const loadingSessionIds = { ...state.loadingSessionIds };
  let blockDescriptorsBySession = state.blockDescriptorsBySession;
  for (const block of retired) delete blocksById[block.id];
  for (const sid of new Set(retired.map((block) => block.sessionId))) {
    const ids = (blockIdsBySession[sid] ?? []).filter((id) => blocksById[id]);
    blockIdsBySession[sid] = ids;
    blockDescriptorsBySession = rebuildSessionBlockDescriptors(
      blockDescriptorsBySession,
      sid,
      ids,
      blocksById
    );
    delete loadedSessionIds[sid];
    delete historyBySession[sid];
    delete loadingSessionIds[sid];
  }
  return {
    blocksById,
    blockIdsBySession,
    loadedSessionIds,
    historyBySession,
    loadingSessionIds,
    blockDescriptorsBySession,
  };
}

function openRuns(sessions: StaveState["sessions"]) {
  const runs = new Map<string, string>();
  for (const session of sessions) {
    const run = session.latestRun;
    if (run && runOpen(run.status)) runs.set(session.id, run.runId);
  }
  return runs;
}

export function restoreStreamBlocks(
  state: StaveState,
  sessions: StaveState["sessions"],
  blocks: readonly PbStreamBlock[]
): Partial<StaveState> {
  const runs = openRuns(sessions);
  const retired = retirePrefixes(state, runs);
  if (!blocks.length) return retired;
  const blocksById = { ...(retired.blocksById ?? state.blocksById) };
  const blockIdsBySession = { ...(retired.blockIdsBySession ?? state.blockIdsBySession) };
  let blockDescriptorsBySession =
    retired.blockDescriptorsBySession ?? state.blockDescriptorsBySession;
  for (const raw of blocks) {
    const sid = raw.sessionId;
    if (!openText(raw, runs.get(sid)) || !extendsPrefix(raw, blocksById[raw.id])) continue;
    const block = mapStreamBlock(raw);
    assertInv08StateSafety(block);
    blocksById[block.id] = block;
    const ids = blockIdsBySession[sid] ?? [];
    if (!ids.includes(block.id)) blockIdsBySession[sid] = [...ids, block.id];
    blockDescriptorsBySession = upsertSessionBlockDescriptor(blockDescriptorsBySession, sid, block);
  }
  return { ...retired, blocksById, blockIdsBySession, blockDescriptorsBySession };
}
