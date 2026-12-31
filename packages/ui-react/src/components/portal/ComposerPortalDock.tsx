import { turnPhase, turnStatus } from "@solir/protocol";
import { ActiveSendReview } from "../SendReview";
import { useState } from "react";
import type { BlockStructuralDescriptor, PlanGoalSnapshot } from "@solir/protocol";
import { currentUserInput, type StaveState } from "@solir/stave";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  FileDiff,
  ListChecks,
  Loader2,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { viewPosition } from "../../primitives/viewPosition";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";

import { PortalPlanCtaCard } from "./PortalPlanCtaCard";
import { PortalRateLimitCard } from "./PortalRateLimitCard";
import { PortalUserInputCard } from "./PortalUserInputCard";

const stepStatus = { completed: "completed", inProgress: "in_progress" } as const;

const EMPTY_DESCRIPTORS: readonly BlockStructuralDescriptor[] = Object.freeze([]);

function selectProposedPlanBlockId(s: StaveState): string | null {
  if (s.isStreaming) return null;
  const descriptors = s.blockDescriptorsBySession[s.activeSessionId] ?? EMPTY_DESCRIPTORS;
  for (let i = descriptors.length - 1; i >= 0; i -= 1) {
    const blk = descriptors[i];
    if (!blk) continue;
    if (blk.phase === turnPhase.proposedPlan && !s.dismissedPlanBlockIds[blk.id]) return blk.id;
    if (blk.role === "user") return null;
  }
  return null;
}

function summarizeSessionDiffStats(descriptors: readonly BlockStructuralDescriptor[]): {
  readonly files: number;
  readonly added: number;
  readonly deleted: number;
} {
  const seenFiles = new Set<string>();
  let added = 0;
  let deleted = 0;
  for (const blk of descriptors) {
    if (blk.kind !== "diff") continue;
    seenFiles.add(blk.filePath || blk.id);
    added += blk.added ?? 0;
    deleted += blk.deleted ?? 0;
  }
  return { files: seenFiles.size, added, deleted };
}

function StepIcon({ status }: { readonly status: string }) {
  if (status === stepStatus.completed)
    return <CheckCircle2 className="size-3 shrink-0 text-[var(--ok)]" />;
  if (status === stepStatus.inProgress)
    return <Loader2 className="size-3 shrink-0 animate-spin text-primary" />;
  return <Circle className="size-3 shrink-0 text-muted-foreground/70" />;
}

function LivePlanPill({ plan }: { readonly plan: PlanGoalSnapshot }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const done = plan.steps.filter((st) => st.status === "completed").length;
  const activeStep = plan.steps.find((st) => st.status === "in_progress");

  return (
    <div data-testid="solir-portal-plan-pill" className="w-full space-y-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-full border border-border/75 bg-card/90 px-3 py-1 text-[11.5px] text-foreground transition-colors hover:bg-secondary/75"
      >
        <ListChecks className="size-3.5 shrink-0 text-primary" />
        <span className="shrink-0 font-medium tabular-nums">
          {t("portal.planProgress", { done, total: plan.steps.length })}
        </span>
        {activeStep && <span className="truncate text-muted-foreground">{activeStep.title}</span>}
        {open && <ChevronDown className="size-3 shrink-0 text-muted-foreground" />}
        {!open && <ChevronRight className="size-3 shrink-0 text-muted-foreground" />}
      </button>
      {open && (
        <ul className="max-h-32 space-y-1 overflow-y-auto rounded-xl border border-border/70 bg-card/95 px-3 py-2 text-xs">
          {plan.steps.map((st) => (
            <li key={st.id} className="flex items-center gap-2">
              <StepIcon status={st.status} />
              <span className="truncate text-foreground/90">{st.title}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PlanModePill({ active }: { readonly active: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (!active) return null;
  return (
    <span
      data-testid="solir-portal-plan-mode-pill"
      className="inline-flex items-center gap-1.5 rounded-full border border-primary/35 bg-primary/10 px-2.5 py-1 text-[11.5px] font-medium text-primary"
    >
      <Compass className="size-3" />
      <span>{t("portal.modePlanBadge")}</span>
      <button
        type="button"
        title={t("portal.modePlanExit")}
        aria-label={t("portal.modePlanExit")}
        onClick={() => void dispatch({ kind: "composer.setCollaborationMode", mode: "default" })}
        className="cursor-pointer rounded-full p-0.5 hover:bg-primary/15"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

function LiveDiffPill({
  files,
  added,
  deleted,
}: {
  readonly files: number;
  readonly added: number;
  readonly deleted: number;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const graph = useStaveGraph();
  const reviewing = useSlice((s) => s.workbenchOpen && s.workbenchTab === "diff");
  if (reviewing || files === 0) return null;
  return (
    <button
      type="button"
      data-testid="solir-portal-diff-pill"
      onClick={() => {
        delete viewPosition(graph, graph.getState().sessionViewKey).diff;
        void dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
      }}
      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-border/80 bg-card px-2.5 text-xs transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
    >
      <FileDiff className="size-3.5 text-muted-foreground" />
      <span className="font-medium">{t("portal.openChanges", { count: files })}</span>
      <span className="text-[var(--ok)] tabular-nums">+{added}</span>
      <span className="text-destructive tabular-nums">-{deleted}</span>
      <ChevronRight className="size-3.5 text-muted-foreground" />
    </button>
  );
}

function useProgressDiffStats() {
  const descriptors = useSlice(
    (s) => s.blockDescriptorsBySession[s.activeSessionId] ?? EMPTY_DESCRIPTORS
  );
  const diffs = useSlice((s) => s.diffs);
  const projectId = useSlice((s) => s.activeProjectId);
  if (!projectId) return summarizeSessionDiffStats(descriptors);
  return {
    files: diffs.length,
    added: diffs.reduce((total, file) => total + file.added, 0),
    deleted: diffs.reduce((total, file) => total + file.deleted, 0),
  };
}

function LiveProgressPillsBar() {
  const plan = useSlice((s) => s.planGoalBySession[s.activeSessionId]);
  const collaborationMode = useSlice((s) => s.collaborationMode);
  const diffStats = useProgressDiffStats();
  const hasPlan = Boolean(plan && plan.steps.length > 0);
  const hasDiff = diffStats.files > 0;
  const isPlanMode = collaborationMode === "plan";
  if (!hasPlan && !hasDiff && !isPlanMode) return null;

  return (
    <div
      data-testid="solir-portal-progress-pills"
      className="flex flex-wrap items-center gap-2 empty:hidden"
    >
      <PlanModePill active={isPlanMode} />
      <LiveDiffPill files={diffStats.files} added={diffStats.added} deleted={diffStats.deleted} />
      {hasPlan && plan && <LivePlanPill plan={plan} />}
    </div>
  );
}

export function ComposerPortalDock() {
  const { t } = useI18n();
  const interrupted = useSlice(
    (s) =>
      s.sessions.find((item) => item.id === s.activeSessionId)?.latestRun?.status ===
      turnStatus.unknown
  );
  const reviewing = useSlice((s) => Boolean(s.composerReview));
  const pendingUserInput = useSlice((s) => currentUserInput(s, s.activeSessionId));
  const rateLimitHit = useSlice((s) => s.rateLimitHitBySession[s.activeSessionId]);
  const proposedPlanBlockId = useSlice(selectProposedPlanBlockId);

  let content = <LiveProgressPillsBar />;
  if (proposedPlanBlockId) content = <PortalPlanCtaCard blockId={proposedPlanBlockId} />;
  if (rateLimitHit) content = <PortalRateLimitCard hit={rateLimitHit} />;
  if (pendingUserInput)
    content = (
      <PortalUserInputCard
        key={JSON.stringify([
          pendingUserInput.sessionId,
          pendingUserInput.runId,
          pendingUserInput.requestId,
        ])}
        prompt={pendingUserInput}
      />
    );
  if (interrupted)
    content = (
      <output className="px-3 py-2 text-xs text-muted-foreground">
        {t("thread.interruptedRun")}
      </output>
    );
  if (reviewing) content = <ActiveSendReview />;
  return (
    <div
      data-above-composer-portal="true"
      className="solir-thread-column max-h-[42dvh] overflow-y-auto overscroll-contain pb-1.5 empty:hidden"
    >
      {content}
    </div>
  );
}
