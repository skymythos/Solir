import type { QueueMutationKindName, TurnForkWorktreeMode } from "@solir/protocol";
import {
  normalizeUniqueTrimmedList,
  ORCHESTRATION_GOVERNANCE_PARSERS,
} from "./parseOrchestrationGovernance";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import type { NonEmptyTrimmedString } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const maximumSearchResults = 100;
const defaultSearchResults = 20;

const FORK_WORKTREE_MODES: ReadonlySet<string> = new Set<TurnForkWorktreeMode>([
  "current",
  "same_worktree",
  "new_worktree",
]);

interface NormalizedQueueFields {
  readonly itemId?: NonEmptyTrimmedString;
  readonly prompt?: NonEmptyTrimmedString;
  readonly orderedIds?: readonly NonEmptyTrimmedString[];
}

const QUEUE_MUTATION_VALIDATORS: Readonly<
  Record<QueueMutationKindName, (fields: NormalizedQueueFields) => boolean>
> = {
  enqueue: (f) => Boolean(f.prompt),
  update: (f) => Boolean(f.itemId && f.prompt),
  reorder: (f) => Boolean(f.orderedIds && f.orderedIds.length > 0),
  remove: (f) => Boolean(f.itemId),
  clear: () => true,
};

function parseSessionSteer(intent: IntentByKind<"session.steer">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  const prompt = parseNonEmptyTrimmed(intent.prompt);
  if (!sessionId || !prompt) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.steer",
      queueItemId: parseOptionalNonEmptyTrimmed(intent.queueItemId),
      expectedRunId: parseOptionalNonEmptyTrimmed(intent.expectedRunId),
      fromComposer: intent.fromComposer,
      sessionId,
      prompt,
      idempotencyKey: parseOptionalNonEmptyTrimmed(intent.idempotencyKey),
    },
  };
}

function parseSessionQueueUpsert(intent: IntentByKind<"session.queueUpsert">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  const validator = QUEUE_MUTATION_VALIDATORS[intent.mutation];
  if (!sessionId || !validator) return { ok: false };
  const itemId = parseOptionalNonEmptyTrimmed(intent.itemId);
  const prompt = parseOptionalNonEmptyTrimmed(intent.prompt);
  const orderedIds = normalizeUniqueTrimmedList(intent.orderedIds);
  if (!validator({ itemId, prompt, orderedIds })) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.queueUpsert",
      expectedRunId: parseOptionalNonEmptyTrimmed(intent.expectedRunId),
      fromComposer: intent.fromComposer,
      sessionId,
      mutation: intent.mutation,
      itemId,
      prompt,
      model: parseOptionalNonEmptyTrimmed(intent.model),
      effort: parseOptionalNonEmptyTrimmed(intent.effort),
      orderedIds,
    },
  };
}

function parseSessionQueueList(intent: IntentByKind<"session.queueList">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: { kind: "session.queueList", sessionId },
  };
}

function parseSessionSetPinned(intent: IntentByKind<"session.setPinned">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.setPinned",
      sessionId,
      pinned: Boolean(intent.pinned),
    },
  };
}

function parseSessionTakeoverLocal(
  intent: IntentByKind<"session.takeoverLocal">
): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.takeoverLocal",
      sessionId,
    },
  };
}

function parseForkSeq(raw: number | undefined): number | null {
  if (raw === undefined) return 0;
  if (!Number.isInteger(raw) || raw < 0) return null;
  return raw;
}

function parseForkMode(raw: TurnForkWorktreeMode | undefined): TurnForkWorktreeMode | null {
  if (raw === undefined) return "current";
  if (!FORK_WORKTREE_MODES.has(raw)) return null;
  return raw;
}

function parseSessionForkAtTurn(intent: IntentByKind<"session.forkAtTurn">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  const upToSeq = parseForkSeq(intent.upToSeq);
  const worktreeMode = parseForkMode(intent.worktreeMode);
  if (!sessionId || upToSeq === null || !worktreeMode) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.forkAtTurn",
      sessionId,
      upToSeq,
      worktreeMode,
    },
  };
}

function parseSearchLimit(raw: number | undefined): number | null {
  if (raw === undefined) return defaultSearchResults;
  if (!Number.isInteger(raw) || raw < 1 || raw > maximumSearchResults) return null;
  return raw;
}

function parseSessionSearch(intent: IntentByKind<"session.search">): ParsedIntentResult {
  const limit = parseSearchLimit(intent.limit);
  if (limit === null) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.search",
      query: intent.query.trim(),
      limit,
    },
  };
}

function parseDagRefresh(intent: IntentByKind<"orchestration.dagRefresh">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return {
    ok: true,
    intent: { kind: "orchestration.dagRefresh", projectId },
  };
}

function parseDagDispatch(intent: IntentByKind<"orchestration.dagDispatch">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const title = parseNonEmptyTrimmed(intent.title);
  const prompt = parseNonEmptyTrimmed(intent.prompt);
  if (!projectId || !title || !prompt) {
    return { ok: false, toast: "Task title and prompt are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "orchestration.dagDispatch",
      projectId,
      taskId: parseOptionalNonEmptyTrimmed(intent.taskId),
      title,
      prompt,
      toolId: parseOptionalNonEmptyTrimmed(intent.toolId),
      dependsOn: normalizeUniqueTrimmedList(intent.dependsOn),
      gateId: parseOptionalNonEmptyTrimmed(intent.gateId),
      allowStaleBase: Boolean(intent.allowStaleBase),
      useWorktree: intent.useWorktree ?? true,
    },
  };
}

function parseGateCreate(intent: IntentByKind<"orchestration.gateCreate">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const title = parseNonEmptyTrimmed(intent.title);
  if (!projectId || !title) {
    return { ok: false, toast: "Gate title is required" };
  }
  return {
    ok: true,
    intent: {
      kind: "orchestration.gateCreate",
      projectId,
      gateId: parseOptionalNonEmptyTrimmed(intent.gateId),
      title,
      prompt: parseOptionalNonEmptyTrimmed(intent.prompt),
    },
  };
}

function parseGateResolve(intent: IntentByKind<"orchestration.gateResolve">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const gateId = parseNonEmptyTrimmed(intent.gateId);
  if (!projectId || !gateId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "orchestration.gateResolve",
      projectId,
      gateId,
      approved: Boolean(intent.approved),
      comment: parseOptionalNonEmptyTrimmed(intent.comment),
    },
  };
}

export const ORCHESTRATION_INTENT_PARSERS = {
  "session.steer": parseSessionSteer,
  "session.queueUpsert": parseSessionQueueUpsert,
  "session.queueList": parseSessionQueueList,
  "session.setPinned": parseSessionSetPinned,
  "session.takeoverLocal": parseSessionTakeoverLocal,
  "session.forkAtTurn": parseSessionForkAtTurn,
  "session.search": parseSessionSearch,
  "orchestration.dagRefresh": parseDagRefresh,
  "orchestration.dagDispatch": parseDagDispatch,
  "orchestration.gateCreate": parseGateCreate,
  "orchestration.gateResolve": parseGateResolve,
  ...ORCHESTRATION_GOVERNANCE_PARSERS,
} as const;
