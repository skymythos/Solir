import { useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  GitBranch,
  ListChecks,
  Loader2,
  X,
} from "lucide-react";
import type {
  PlanGoalSnapshot,
  PlanStepStatusName,
  SubagentActivityItem,
  SubagentStatusName,
  WorktreeRecoveryNotice,
} from "@solir/protocol";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const EMPTY_SUBAGENTS: readonly SubagentActivityItem[] = Object.freeze([]);

const SUBAGENT_STATUS_META: Readonly<
  Record<
    SubagentStatusName,
    {
      readonly labelKey: MessageKey;
      readonly variant: "secondary" | "outline" | "ok" | "warn" | "destructive";
    }
  >
> = {
  pending: { labelKey: "sidebar.pendingCount", variant: "secondary" },
  running: { labelKey: "projectTabs.statusRunning", variant: "outline" },
  waiting_approval: { labelKey: "projectTabs.statusWaitingApproval", variant: "warn" },
  completed: { labelKey: "projectTabs.statusDone", variant: "ok" },
  failed: { labelKey: "projectTabs.statusFailed", variant: "destructive" },
  interrupted: { labelKey: "projectTabs.statusInterrupted", variant: "warn" },
};

function CollapseChevron({ open }: { readonly open: boolean }) {
  if (open) return <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />;
  return <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />;
}

function PlanStepStatusIcon({ status }: { readonly status: PlanStepStatusName }) {
  if (status === "completed") {
    return <CheckCircle2 className="size-3.5 shrink-0 text-[var(--ok)]" />;
  }
  if (status === "in_progress") {
    return <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />;
  }
  if (status === "blocked") {
    return <AlertTriangle className="size-3.5 shrink-0 text-[var(--warn)]" />;
  }
  return <Circle className="size-3.5 shrink-0 text-muted-foreground/70" />;
}

function planStepTitleClass(status: PlanStepStatusName): string {
  if (status === "completed") return "text-muted-foreground line-through";
  if (status === "in_progress") return "font-medium text-foreground";
  return "text-foreground/85";
}

function summaryClampClass(expanded: boolean): string {
  if (expanded) return "whitespace-pre-wrap [overflow-wrap:anywhere]";
  return "truncate";
}

function RecoveryNoticeBanner({ notice }: { readonly notice: WorktreeRecoveryNotice }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const shortCommit = notice.baseCommit.slice(0, 7) || "HEAD";

  return (
    <div
      data-testid="solir-worktree-recovery-banner"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warn)]/30 bg-[color-mix(in_srgb,var(--warn)_8%,transparent)] px-3 py-2"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <GitBranch className="mt-0.5 size-3.5 shrink-0 text-[var(--warn)]" />
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-medium text-foreground">{t("orch.recoveryTitle")}</div>
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            {t("orch.recoveryDesc", { branch: notice.branch, commit: shortCommit })}
          </p>
        </div>
      </div>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => void dispatch({ kind: "worktree.dismissRecoveryNotice" })}
        className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
      >
        <X className="size-3" />
        <span>{t("orch.recoveryDismiss")}</span>
      </Button>
    </div>
  );
}

function PlanGoalCard({ plan }: { readonly plan: PlanGoalSnapshot }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const doneCount = plan.steps.filter((step) => step.status === "completed").length;

  return (
    <div
      data-testid="solir-plan-goal-card"
      className="rounded-xl border border-border/80 bg-card/75 px-3 py-2"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <CollapseChevron open={open} />
          <ListChecks className="size-3.5 shrink-0 text-primary/80" />
          <span className="shrink-0 text-xs font-medium text-foreground">
            {t("orch.planTitle")}
          </span>
          {plan.objective && (
            <span className="min-w-0 truncate text-xs text-muted-foreground">{plan.objective}</span>
          )}
        </div>
        <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground">
          {doneCount}/{plan.steps.length}
        </span>
      </button>

      {open && (
        <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto border-t border-border/60 pt-2">
          {plan.steps.map((step) => (
            <li key={step.id} className="flex items-center gap-2 text-xs">
              <PlanStepStatusIcon status={step.status} />
              <span className={cn("min-w-0 flex-1 truncate", planStepTitleClass(step.status))}>
                {step.title}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SubagentRow({ item }: { readonly item: SubagentActivityItem }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const meta = SUBAGENT_STATUS_META[item.status];

  return (
    <button
      type="button"
      data-testid={`solir-subagent-row-${item.id}`}
      aria-expanded={expanded}
      onClick={() => setExpanded((prev) => !prev)}
      className="flex w-full cursor-pointer flex-col gap-1 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-left transition-colors hover:bg-background/90"
    >
      <div className="flex w-full items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <CollapseChevron open={expanded} />
          <span className="truncate text-xs font-medium text-foreground">{item.role}</span>
          {item.toolId && (
            <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
              {item.toolId}
            </span>
          )}
          {item.model && (
            <span className="hidden shrink-0 font-mono text-[10.5px] text-muted-foreground/80 sm:inline">
              {item.model}
            </span>
          )}
        </div>
        <Badge variant={meta.variant} className="shrink-0 text-[10px]">
          {item.status === "running" && (
            <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
          )}
          <span>{t(meta.labelKey)}</span>
        </Badge>
      </div>
      {item.summary && (
        <p className={cn("pl-5 text-[11.5px] text-muted-foreground", summaryClampClass(expanded))}>
          {item.summary}
        </p>
      )}
    </button>
  );
}

function SubagentActivityDrawer({
  subagents,
}: {
  readonly subagents: readonly SubagentActivityItem[];
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);

  return (
    <div
      data-testid="solir-subagent-activity-drawer"
      className="rounded-xl border border-border/80 bg-card/75 px-3 py-2"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
      >
        <div className="flex items-center gap-2">
          <CollapseChevron open={open} />
          <Bot className="size-3.5 shrink-0 text-primary/80" />
          <span className="text-xs font-medium text-foreground">{t("orch.subagentsTitle")}</span>
        </div>
        <Badge variant="secondary" className="text-[10.5px]">
          {subagents.length}
        </Badge>
      </button>

      {open && (
        <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto border-t border-border/60 pt-2">
          {subagents.map((item) => (
            <SubagentRow key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}

export function OrchestrationStatusStrip() {
  const notice = useSlice((s) => s.worktreeRecoveryNotice);
  const plan = useSlice((s) => s.planGoalBySession[s.activeSessionId] ?? null);
  const subagents = useSlice((s) => s.subagentsBySession[s.activeSessionId] ?? EMPTY_SUBAGENTS);

  const hasPlan = Boolean(plan && plan.steps.length > 0);
  const hasSubagents = subagents.length > 0;
  if (!notice && !hasPlan && !hasSubagents) return null;

  return (
    <div
      data-testid="solir-orchestration-status-strip"
      className="mx-auto w-full max-w-[748px] shrink-0 space-y-2 px-6 pt-3"
    >
      {notice && <RecoveryNoticeBanner notice={notice} />}
      {hasPlan && plan && <PlanGoalCard plan={plan} />}
      {hasSubagents && <SubagentActivityDrawer subagents={subagents} />}
    </div>
  );
}
