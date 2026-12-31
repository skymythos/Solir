import { dagPatch, dagSnapshotPatch } from "../state/orchestrationState";
import { isClefRpcError } from "../clef/errors";
import {
  ClefOp,
  DagDispatchRequestSchema,
  DagDispatchResponseSchema,
  DagGateCreateRequestSchema,
  DagGateResolveRequestSchema,
  DagGetRequestSchema,
  DagSnapshotSchema,
  DecisionGateSchema,
} from "@solir/protocol";
import { mapDagSnapshot, mapDagTask, mapDecisionGate } from "../clef/dagMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";

type OrchestrationDagHandlers = Pick<
  ParsedIntentRegistry,
  | "orchestration.dagRefresh"
  | "orchestration.dagDispatch"
  | "orchestration.gateCreate"
  | "orchestration.gateResolve"
>;

export async function handleDagRefresh(ctx: ControllerContext, projectId: string): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load task DAG", async () => {
    const snap = mapDagSnapshot(
      await ctx.clef.call({
        op: ClefOp.ORCHESTRATION_DAG_GET,
        reqSchema: DagGetRequestSchema,
        reqInit: { projectId },
        resSchema: DagSnapshotSchema,
      })
    );
    if (snap.projectId !== projectId) return;
    ctx.store.setState((s) => dagSnapshotPatch(s, snap));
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
      ctx.store.setState(dagPatch(intent.projectId, { task }));
    }
    ctx.showToast(`Dispatched task "${res.task?.title || intent.title}"`);
  });
}

async function commitGate(
  ctx: ControllerContext,
  projectId: string,
  fallback: string,
  action: () => Promise<void>
) {
  await runWithErrorToast(ctx, fallback, async () => {
    try {
      await action();
    } catch (err) {
      if (isClefRpcError(err) && err.reason === "DECISION_GATE_CONFLICT")
        await handleDagRefresh(ctx, projectId);
      throw err;
    }
  });
}

async function handleGateCreate(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"orchestration.gateCreate">
): Promise<void> {
  await commitGate(ctx, intent.projectId, "Failed to create decision gate", async () => {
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
    ctx.store.setState(dagPatch(intent.projectId, { gate }));
    ctx.showToast(`Created decision gate "${gate.title}"`);
  });
}

async function handleGateResolve(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"orchestration.gateResolve">
): Promise<void> {
  await commitGate(ctx, intent.projectId, "Failed to resolve decision gate", async () => {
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
    ctx.store.setState(dagPatch(intent.projectId, { gate }));
    if (gate.approved) {
      ctx.showToast("Decision gate approved");
      return;
    }
    ctx.showToast("Decision gate rejected");
  });
}

export function createOrchestrationDagHandlers(ctx: ControllerContext): OrchestrationDagHandlers {
  return {
    "orchestration.dagRefresh": (intent) => handleDagRefresh(ctx, intent.projectId),
    "orchestration.dagDispatch": (intent) => handleDagDispatch(ctx, intent),
    "orchestration.gateCreate": (intent) => handleGateCreate(ctx, intent),
    "orchestration.gateResolve": (intent) => handleGateResolve(ctx, intent),
  };
}
