import { describe, expect, it, vi } from "vite-plus/test";
import { createSolirI18n } from "@solir/i18n";
import {
  ClefOp,
  DagSnapshotSchema,
  DecisionGateSchema,
  StatusCode,
  SyncDeltaOp,
  SyncDeltaSchema,
  create,
  toBinary,
} from "@solir/protocol";
import { ClefRpcError } from "./clef/errors";
import {
  createOrchestrationDagHandlers,
  handleDagRefresh,
} from "./controllers/orchestrationDagHelpers";
import { ORCHESTRATION_DELTA_REDUCERS } from "./clef/syncOrchestrationReducers";
import { parseIntentAtBoundary } from "./intents";
import { dagPatch } from "./state/orchestrationState";
import { workbenchTest } from "./testSupport/workbenchTest";

const projectId = "project";
const gateId = "publish";
const question = create(DecisionGateSchema, { id: gateId, projectId, title: "Publish" });
const answer = create(DecisionGateSchema, {
  id: gateId,
  projectId,
  title: "Publish",
  resolved: true,
  resolvedBy: "first",
  approved: false,
});

function setup() {
  const { store, ctx, call } = workbenchTest("task.go");
  const context = { ...ctx, i18n: createSolirI18n(), showToast: vi.fn() };
  const handlers = createOrchestrationDagHandlers(context);
  const dag = () => store.getState().dagByProjectId[projectId];
  const emit = (revision: bigint) => {
    const snap = create(DagSnapshotSchema, { projectId, revision, gates: [question] });
    const delta = create(SyncDeltaSchema, { payload: toBinary(DagSnapshotSchema, snap) });
    const reduce = ORCHESTRATION_DELTA_REDUCERS[SyncDeltaOp.DAG_UPDATED]!;
    store.setState(reduce(store.getState(), delta));
  };
  return { store, call, context, handlers, dag, emit };
}

describe("Decision receipts", () => {
  it("keeps terminal answers when create receipts, refresh and sync arrive late", async () => {
    const { store, call, context, dag, emit } = setup();
    emit(2n);
    call.mockResolvedValueOnce(
      create(DagSnapshotSchema, { projectId, revision: 1n, gates: [question] })
    );
    const pending = handleDagRefresh(context, projectId);
    store.setState(dagPatch(projectId, { gate: answer }));
    store.setState(dagPatch(projectId, { gate: question }));
    emit(1n);
    expect(dag()?.revision).toBe(2);
    emit(2n);
    await pending;
    expect(dag()?.revision).toBe(2);
    expect(dag()?.gates).toMatchObject([{ resolved: true, approved: false, resolvedBy: "first" }]);
  });

  it("refreshes the winning answer after a cross-window conflict without retrying", async () => {
    const { call, handlers, dag, emit } = setup();
    emit(1n);
    const conflict = new ClefRpcError({
      reason: "DECISION_GATE_CONFLICT",
      code: StatusCode.ABORTED,
    });
    call.mockRejectedValueOnce(conflict);
    call.mockResolvedValueOnce(
      create(DagSnapshotSchema, { projectId, revision: 2n, gates: [answer] })
    );
    const input = parseIntentAtBoundary({
      kind: "orchestration.gateResolve",
      projectId,
      gateId,
      approved: true,
    });
    if (!input.ok || input.intent.kind !== "orchestration.gateResolve")
      throw new Error("Gate intent");
    await handlers["orchestration.gateResolve"](input.intent);
    expect(call.mock.calls.map(([spec]) => spec.op)).toEqual([
      ClefOp.ORCHESTRATION_GATE_RESOLVE,
      ClefOp.ORCHESTRATION_DAG_GET,
    ]);
    expect(dag()?.gates).toMatchObject([{ resolved: true, approved: false, resolvedBy: "first" }]);
  });
});
