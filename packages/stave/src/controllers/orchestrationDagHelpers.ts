import {
  ClefOp,
  DagDispatchRequestSchema,
  DagDispatchResponseSchema,
  DagGateCreateRequestSchema,
  DagGateResolveRequestSchema,
  DagGetRequestSchema,
  DagSnapshotSchema,
  DecisionGateSchema,
  type DagSnapshotSummary,
  type DagTaskItem,
  type DecisionGateItem,
} from "@solir/protocol";
import { mapDagSnapshot, mapDagTask, mapDecisionGate } from "../clef/orchestrationMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { runWithErrorToast, type ControllerContext } from "./types";

export type OrchestrationDagHandlers = Pick<
  ParsedIntentRegistry,
  | "orchestration.dagRefresh"
  | "orchestration.dagDispatch"
  | "orchestration.gateCreate"
  | "orchestration.gateResolve"
>;

function upsertDagTaskInSnapshot(
  prev: DagSnapshotSummary | undefined,
  projectId: string,
  task: DagTaskItem
): DagSnapshotSummary {
  const base: DagSnapshotSummary = prev ?? { projectId, tasks: [], gates: [], revision: 0 };
  const idx = base.tasks.findIndex((t) => t.id === task.id);
  if (idx === -1) {
    return { ...base, tasks: [...base.tasks, task] };
  }
  const nextTasks = base.tasks.map((t, i) => {
    if (i === idx) return task;
    return t;
  });
  return { ...base, tasks: nextTasks };
}

function upsertDagGateInSnapshot(
  prev: DagSnapshotSummary | undefined,
  projectId: string,
  gate: DecisionGateItem
): DagSnapshotSummary {
  const base: DagSnapshotSummary = prev ?? { projectId, tasks: [], gates: [], revision: 0 };
  const idx = base.gates.findIndex((g) => g.id === gate.id);
  if (idx === -1) {
    return { ...base, gates: [...base.gates, gate] };
  }
  const nextGates = base.gates.map((g, i) => {
    if (i === idx) return gate;
    return g;
  });
  return { ...base, gates: nextGates };
}

async function handleDagRefresh(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"orchestration.dagRefresh">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load task DAG", async () => {
    const snap = mapDagSnapshot(
      await ctx.clef.call({
        op: ClefOp.ORCHESTRATION_DAG_GET,
        reqSchema: DagGetRequestSchema,
        reqInit: { projectId: intent.projectId },
        resSchema: DagSnapshotSchema,
      })
    );
    const projectId = snap.projectId || intent.projectId;
    ctx.store.setState((s) => ({
      dagByProjectId: { ...s.dagByProjectId, [projectId]: snap },
    }));
  });
}

async function handleDagDispatch(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"orchestration.dagDispatch">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to dispatch DAG task", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.ORCHESTRATION_DAG_DISPATCH,
      reqSchema: DagDispatchRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        taskId: intent.taskId ?? "",
        title: intent.title,
        prompt: intent.prompt,
        toolId: intent.toolId ?? ctx.store.getState().selectedCli,
        dependsOn: [...(intent.dependsOn ?? [])],
        gateId: intent.gateId ?? "",
        allowStaleBase: intent.allowStaleBase,
        useWorktree: intent.useWorktree,
      },
      resSchema: DagDispatchResponseSchema,
    });
    if (res.refused) {
      ctx.showToast(res.refusalReason || "DAG task dispatch refused");
      return;
    }
    if (res.task) {
      const task = mapDagTask(res.task);
      ctx.store.setState((s) => ({
        dagByProjectId: {
          ...s.dagByProjectId,
          [intent.projectId]: upsertDagTaskInSnapshot(
            s.dagByProjectId[intent.projectId],
            intent.projectId,
            task
          ),
        },
      }));
    }
    ctx.showToast(`Dispatched task "${res.task?.title || intent.title}"`);
  });
}

async function handleGateCreate(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"orchestration.gateCreate">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to create decision gate", async () => {
    const gate = mapDecisionGate(
      await ctx.clef.call({
        op: ClefOp.ORCHESTRATION_GATE_CREATE,
        reqSchema: DagGateCreateRequestSchema,
        reqInit: {
          projectId: intent.projectId,
          gateId: intent.gateId ?? "",
          title: intent.title,
          prompt: intent.prompt ?? "",
        },
        resSchema: DecisionGateSchema,
      })
    );
    ctx.store.setState((s) => ({
      dagByProjectId: {
        ...s.dagByProjectId,
        [intent.projectId]: upsertDagGateInSnapshot(
          s.dagByProjectId[intent.projectId],
          intent.projectId,
          gate
        ),
      },
    }));
    ctx.showToast(`Created decision gate "${gate.title}"`);
  });
}

async function handleGateResolve(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"orchestration.gateResolve">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to resolve decision gate", async () => {
    const gate = mapDecisionGate(
      await ctx.clef.call({
        op: ClefOp.ORCHESTRATION_GATE_RESOLVE,
        reqSchema: DagGateResolveRequestSchema,
        reqInit: {
          projectId: intent.projectId,
          gateId: intent.gateId,
          approved: intent.approved,
          comment: intent.comment ?? "",
        },
        resSchema: DecisionGateSchema,
      })
    );
    ctx.store.setState((s) => ({
      dagByProjectId: {
        ...s.dagByProjectId,
        [intent.projectId]: upsertDagGateInSnapshot(
          s.dagByProjectId[intent.projectId],
          intent.projectId,
          gate
        ),
      },
    }));
    if (intent.approved) {
      ctx.showToast("Decision gate approved");
      return;
    }
    ctx.showToast("Decision gate rejected");
  });
}

export function createOrchestrationDagHandlers(ctx: ControllerContext): OrchestrationDagHandlers {
  return {
    "orchestration.dagRefresh": (intent) => handleDagRefresh(ctx, intent),
    "orchestration.dagDispatch": (intent) => handleDagDispatch(ctx, intent),
    "orchestration.gateCreate": (intent) => handleGateCreate(ctx, intent),
    "orchestration.gateResolve": (intent) => handleGateResolve(ctx, intent),
  };
}
