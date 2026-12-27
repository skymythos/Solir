import { commitWidth } from "@solir/protocol";
import { ArrowUpRight, Check, RefreshCw, X } from "lucide-react";
import type {
  DagTaskItem,
  DagTaskStatusName,
  DecisionGateItem,
  WorkspaceProject,
} from "@solir/protocol";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";
import { DagDispatchBar } from "./ProjectDagForms";
import { DagGateCreateBar } from "./ProjectDagGateForm";

const proofPrefix = 8;

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

interface DagStatusMeta {
  readonly labelKey: MessageKey;
  readonly badgeVariant?: BadgeVariant;
  readonly toneClass: string;
}

const EMPTY_TASKS: readonly DagTaskItem[] = Object.freeze([]);
const EMPTY_GATES: readonly DecisionGateItem[] = Object.freeze([]);

const DAG_STATUS_META: Readonly<Record<DagTaskStatusName, DagStatusMeta>> = {
  blocked: { labelKey: "sidebar.pendingCount", toneClass: "text-muted-foreground" },
  ready: { labelKey: "maas.installed", toneClass: "text-muted-foreground" },
  running: { labelKey: "projectTabs.statusRunning", badgeVariant: "outline", toneClass: "" },
  waiting_gate: { labelKey: "sidebar.gatePending", badgeVariant: "warn", toneClass: "" },
  completed: { labelKey: "projectTabs.statusDone", toneClass: "text-[var(--ok)]" },
  failed: { labelKey: "projectTabs.statusFailed", badgeVariant: "destructive", toneClass: "" },
};

function DagStatusIndicator({ status }: { readonly status: DagTaskStatusName }) {
  const { t } = useI18n();
  const meta = DAG_STATUS_META[status];
  if (!meta.badgeVariant) {
    return <span className={`text-xs ${meta.toneClass}`}>{t(meta.labelKey)}</span>;
  }
  return (
    <Badge variant={meta.badgeVariant}>
      {status === "running" && (
        <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
      )}
      <span>{t(meta.labelKey)}</span>
    </Badge>
  );
}

function DecisionGateRow({ gate }: { readonly gate: DecisionGateItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  const resolveGate = (approved: boolean) => {
    void dispatch({
      kind: "orchestration.gateResolve",
      projectId: gate.projectId,
      gateId: gate.id,
      approved,
    });
  };

  return (
    <div
      data-testid={`solir-dag-gate-${gate.id}`}
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium text-foreground">{gate.title}</span>
          <Badge variant="warn">{t("sidebar.gatePending")}</Badge>
        </div>
        {gate.prompt && (
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">{gate.prompt}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          size="sm"
          variant="outline"
          onClick={() => resolveGate(false)}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <X className="size-3" />
          <span>{t("orch.gateReject")}</span>
        </Button>
        <Button size="sm" onClick={() => resolveGate(true)} className="h-7 gap-1 px-2.5 text-xs">
          <Check className="size-3" />
          <span>{t("orch.gateApprove")}</span>
        </Button>
      </div>
    </div>
  );
}

function DagTaskRow({ task }: { readonly task: DagTaskItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const metaLine = [task.id, task.toolId, task.baseCommit.slice(0, commitWidth.short)]
    .filter(Boolean)
    .join(" · ");

  return (
    <div data-testid={`solir-dag-task-${task.id}`} className="space-y-1 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="truncate font-sans text-[13.5px] font-medium text-foreground">
          {task.title}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <DagStatusIndicator status={task.status} />
          {task.worktreeDrifted && (
            <Badge variant="warn" data-testid={`solir-dag-drift-${task.id}`}>
              {t("orch.dagDriftBadge")}
            </Badge>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="font-mono">{metaLine}</span>
        {task.sessionId && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true">·</span>
            <button
              type="button"
              data-testid={`solir-dag-session-jump-${task.id}`}
              aria-label={t("orch.dagOpenSessionAria", { sessionId: task.sessionId })}
              onClick={() => void dispatch({ kind: "session.select", sessionId: task.sessionId })}
              className="inline-flex cursor-pointer items-center gap-0.5 font-mono text-primary hover:underline"
            >
              <span>{task.sessionId}</span>
              <ArrowUpRight className="size-3" />
            </button>
          </span>
        )}
        {task.exitProof?.proven && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true">·</span>
            <span
              data-testid={`solir-dag-proof-${task.id}`}
              title={task.exitProof.outputSha256.slice(0, proofPrefix)}
              className="text-[var(--ok)]"
            >
              {t("orch.dagProofBadge")}
            </span>
          </span>
        )}
      </div>
      {task.dependsOn.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <span>{t("orch.dagDepsLabel")}</span>
          <span className="font-mono text-foreground/80">{task.dependsOn.join(", ")}</span>
        </div>
      )}
    </div>
  );
}

export function ProjectDagBoardPanel({ project }: { readonly project: WorkspaceProject }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const dag = useSlice((s) => s.dagByProjectId[project.id] ?? null);
  const tasks = dag?.tasks ?? EMPTY_TASKS;
  const gates = dag?.gates ?? EMPTY_GATES;
  const unresolvedGates = gates.filter((g) => !g.resolved);

  return (
    <div data-testid="solir-project-dag-board" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          {t("orch.dagTitle")}
        </h3>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void dispatch({ kind: "orchestration.dagRefresh", projectId: project.id })}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <RefreshCw className="size-3" />
          <span>{t("workbench.refreshDiff")}</span>
        </Button>
      </div>

      <DagDispatchBar projectId={project.id} existingTasks={tasks} existingGates={gates} />

      <DagGateCreateBar projectId={project.id} />

      {unresolvedGates.length > 0 && (
        <div
          data-testid="solir-dag-gates-section"
          className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-[var(--warn)]/35 bg-[color-mix(in_srgb,var(--warn)_6%,transparent)]"
        >
          {unresolvedGates.map((gate) => (
            <DecisionGateRow key={gate.id} gate={gate} />
          ))}
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {tasks.length === 0 && (
          <p className="px-6 py-8 text-center text-xs leading-relaxed text-muted-foreground">
            {t("orch.dagEmpty")}
          </p>
        )}
        {tasks.length > 0 && (
          <div className="divide-y divide-border/50">
            {tasks.map((task) => (
              <DagTaskRow key={task.id} task={task} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
