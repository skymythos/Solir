import {
  DagTaskStatus as PbDagTaskStatus,
  type DagSnapshot,
  type DagSnapshotSummary,
  type DagTask,
  type DagTaskItem,
  type DagTaskStatusName,
  type DecisionGate,
  type DecisionGateItem,
  type DurableExitProof,
  type DurableExitProofSummary,
} from "@solir/protocol";

const DAG_TASK_STATUS_MAP: Readonly<Record<number, DagTaskStatusName>> = {
  [PbDagTaskStatus.BLOCKED]: "blocked",
  [PbDagTaskStatus.READY]: "ready",
  [PbDagTaskStatus.RUNNING]: "running",
  [PbDagTaskStatus.WAITING_GATE]: "waiting_gate",
  [PbDagTaskStatus.COMPLETED]: "completed",
  [PbDagTaskStatus.FAILED]: "failed",
};

function mapOptionalExitProof(pb?: DurableExitProof): DurableExitProofSummary | undefined {
  if (!pb) return undefined;
  return {
    exitCode: pb.exitCode,
    outputSha256: pb.outputSha256,
    finishedAtUnixMs: Number(pb.finishedAtUnixMs),
    proven: pb.proven,
  };
}

export function mapDagTask(pb: DagTask): DagTaskItem {
  return {
    id: pb.id,
    projectId: pb.projectId,
    title: pb.title,
    prompt: pb.prompt,
    sessionId: pb.sessionId,
    toolId: pb.toolId,
    dependsOn: [...pb.dependsOn],
    gateId: pb.gateId,
    status: DAG_TASK_STATUS_MAP[pb.status] ?? "blocked",
    worktreeDrifted: pb.worktreeDrifted,
    baseCommit: pb.baseCommit,
    useWorktree: Boolean(pb.useWorktree),
    exitProof: mapOptionalExitProof(pb.exitProof),
    updatedAt: pb.updatedAt || new Date().toISOString(),
  };
}

export function mapDecisionGate(pb: DecisionGate): DecisionGateItem {
  return {
    id: pb.id,
    projectId: pb.projectId,
    title: pb.title,
    prompt: pb.prompt,
    resolved: pb.resolved,
    approved: pb.approved,
    resolvedBy: pb.resolvedBy,
    resolvedAt: pb.resolvedAt,
  };
}

export function mapDagSnapshot(pb: DagSnapshot): DagSnapshotSummary {
  return {
    projectId: pb.projectId,
    tasks: pb.tasks.map(mapDagTask),
    gates: pb.gates.map(mapDecisionGate),
    revision: Number(pb.revision),
  };
}
