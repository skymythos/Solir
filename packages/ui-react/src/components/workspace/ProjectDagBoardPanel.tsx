import { useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  GitCommitVertical,
  GitFork,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import type {
  DagTaskItem,
  DagTaskStatusName,
  DecisionGateItem,
  WorkspaceProject,
} from "@solir/protocol";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";

const EMPTY_TASKS: readonly DagTaskItem[] = Object.freeze([]);
const EMPTY_GATES: readonly DecisionGateItem[] = Object.freeze([]);

const DAG_STATUS_META: Readonly<
  Record<
    DagTaskStatusName,
    {
      readonly labelKey: MessageKey;
      readonly variant: "secondary" | "outline" | "ok" | "warn" | "destructive";
    }
  >
> = {
  blocked: { labelKey: "sidebar.pendingCount", variant: "secondary" },
  ready: { labelKey: "maas.installed", variant: "outline" },
  running: { labelKey: "projectTabs.statusRunning", variant: "outline" },
  waiting_gate: { labelKey: "sidebar.gatePending", variant: "warn" },
  completed: { labelKey: "projectTabs.statusDone", variant: "ok" },
  failed: { labelKey: "projectTabs.statusFailed", variant: "destructive" },
};

function DagDispatchBar({ projectId }: { readonly projectId: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const canSubmit = Boolean(title.trim() && prompt.trim());

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    const cleanTitle = title.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanTitle || !cleanPrompt) return;
    void dispatch({
      kind: "orchestration.dagDispatch",
      projectId,
      title: cleanTitle,
      prompt: cleanPrompt,
    });
    setTitle("");
    setPrompt("");
  };

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="solir-dag-dispatch-form"
      className="space-y-2 rounded-2xl border border-border/80 bg-card/75 p-3.5"
    >
      <div className="text-xs font-medium text-foreground">{t("orch.dagDispatchTitle")}</div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t("orch.dagTaskTitlePlaceholder")}
          aria-label={t("orch.dagTaskTitlePlaceholder")}
          className="h-8 bg-background/85 text-xs sm:w-56 sm:shrink-0"
        />
        <Input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t("orch.dagTaskPromptPlaceholder")}
          aria-label={t("orch.dagTaskPromptPlaceholder")}
          className="h-8 flex-1 bg-background/85 text-xs"
        />
        <Button type="submit" size="sm" disabled={!canSubmit} className="h-8 shrink-0 gap-1.5 px-3">
          <Send className="size-3" />
          <span>{t("orch.dagDispatchAction")}</span>
        </Button>
      </div>
    </form>
  );
}

function DecisionGateCard({ gate }: { readonly gate: DecisionGateItem }) {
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
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--warn)]/35 bg-[color-mix(in_srgb,var(--warn)_7%,transparent)] px-4 py-3"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <GitCommitVertical className="size-3.5 shrink-0 text-[var(--warn)]" />
          <span className="text-[13px] font-medium text-foreground">{gate.title}</span>
          <Badge variant="warn" className="text-[10px]">
            {t("sidebar.gatePending")}
          </Badge>
        </div>
        {gate.prompt && (
          <p className="text-xs leading-relaxed text-muted-foreground">{gate.prompt}</p>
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

function DagTaskCard({ task }: { readonly task: DagTaskItem }) {
  const { t } = useI18n();
  const statusMeta = DAG_STATUS_META[task.status];
  const shortCommit = task.baseCommit.slice(0, 7);

  return (
    <div
      data-testid={`solir-dag-task-${task.id}`}
      className="space-y-2 rounded-xl border border-border/80 bg-card/75 px-4 py-3 transition-colors hover:border-border-strong hover:bg-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-sans text-[13.5px] font-medium text-foreground">
              {task.title}
            </span>
            <Badge variant={statusMeta.variant} className="text-[10.5px]">
              {task.status === "running" && (
                <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
              )}
              <span>{t(statusMeta.labelKey)}</span>
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
            <span>{task.id}</span>
            {task.toolId && <span>{task.toolId}</span>}
            {shortCommit && <span>{shortCommit}</span>}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {task.worktreeDrifted && (
            <Badge variant="warn" data-testid={`solir-dag-drift-${task.id}`}>
              <AlertTriangle className="size-3" />
              <span>{t("orch.dagDriftBadge")}</span>
            </Badge>
          )}
          {task.exitProof?.proven && (
            <Badge variant="ok" data-testid={`solir-dag-proof-${task.id}`}>
              <ShieldCheck className="size-3" />
              <span>{t("orch.dagProofBadge")}</span>
              <span className="opacity-80">{task.exitProof.outputSha256.slice(0, 8)}</span>
            </Badge>
          )}
        </div>
      </div>

      {task.dependsOn.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <span>{t("orch.dagDepsLabel")}</span>
          {task.dependsOn.map((depId) => (
            <span
              key={depId}
              className="rounded-md border border-border/70 bg-secondary/60 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground/80"
            >
              {depId}
            </span>
          ))}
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
    <div data-testid="solir-project-dag-board" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GitFork className="size-4 text-primary/80" />
          <h3 className="font-sans text-sm font-semibold text-foreground">{t("orch.dagTitle")}</h3>
        </div>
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

      <DagDispatchBar projectId={project.id} />

      {unresolvedGates.length > 0 && (
        <div data-testid="solir-dag-gates-section" className="space-y-2">
          {unresolvedGates.map((gate) => (
            <DecisionGateCard key={gate.id} gate={gate} />
          ))}
        </div>
      )}

      {tasks.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border bg-card/55 p-6 text-center">
          <GitFork className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p className="text-xs leading-relaxed text-muted-foreground">{t("orch.dagEmpty")}</p>
        </div>
      )}

      {tasks.length > 0 && (
        <div className="space-y-2">
          {tasks.map((task) => (
            <DagTaskCard key={task.id} task={task} />
          ))}
        </div>
      )}
    </div>
  );
}
