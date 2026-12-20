import { ActiveSendReview } from "../SendReview";
import { useState } from "react";
import type { BlockStructuralDescriptor, PlanGoalSnapshot } from "@solir/protocol";
import type { AuthoritativeApprovalRecord, StaveState } from "@solir/stave";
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
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { PortalApprovalCard } from "./PortalApprovalCard";
import { PortalPlanCtaCard } from "./PortalPlanCtaCard";
import { PortalRateLimitCard } from "./PortalRateLimitCard";
import { PortalUserInputCard } from "./PortalUserInputCard";

const EMPTY_DESCRIPTORS: readonly BlockStructuralDescriptor[] = Object.freeze([]);

export function selectPendingSessionApproval(
  s: Pick<StaveState, "approvalsById" | "activeSessionId" | "activeApprovalModalId">
): AuthoritativeApprovalRecord | undefined {
  return Object.values(s.approvalsById).find(
    (ap) =>
      ap.status === "pending" &&
      ap.id !== s.activeApprovalModalId &&
      (!ap.sessionId || ap.sessionId === s.activeSessionId)
  );
}

export function selectConcurrentSessionApproval(
  s: Pick<StaveState, "approvalsById" | "activeSessionId" | "activeApprovalModalId">
): AuthoritativeApprovalRecord | undefined {
  const first = selectPendingSessionApproval(s);
  if (!first || first.sessionId || !s.activeSessionId) return undefined;
  return Object.values(s.approvalsById).find(
    (ap) =>
      ap.status === "pending" &&
      ap.id !== s.activeApprovalModalId &&
      ap.sessionId === s.activeSessionId
  );
}

function selectProposedPlanBlockId(s: StaveState): string | null {
  if (s.isStreaming) return null;
  const descriptors = s.blockDescriptorsBySession[s.activeSessionId] ?? EMPTY_DESCRIPTORS;
  for (let i = descriptors.length - 1; i >= 0; i -= 1) {
    const blk = descriptors[i];
    if (!blk) continue;
    if (blk.phase === "proposed_plan" && !s.dismissedPlanBlockIds[blk.id]) return blk.id;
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
  if (status === "completed") return <CheckCircle2 className="size-3 shrink-0 text-[var(--ok)]" />;
  if (status === "in_progress")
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
  const reviewing = useSlice((s) => s.workbenchOpen && s.workbenchTab === "diff");
  if (reviewing || files === 0 || (added === 0 && deleted === 0)) return null;
  return (
    <button
      type="button"
      data-testid="solir-portal-diff-pill"
      onClick={() => void dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" })}
      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-foreground/[0.04] px-2 text-xs transition-colors hover:bg-foreground/[0.08]"
    >
      <FileDiff className="size-3.5 text-muted-foreground" />
      <span className="text-[var(--ok)] tabular-nums">+{added}</span>
      <span className="text-destructive tabular-nums">-{deleted}</span>
      <span className="font-sans text-muted-foreground">
        {t("portal.liveDiffSummary", { count: files })}
      </span>
    </button>
  );
}

function useProgressDiffStats() {
  const descriptors = useSlice(
    (s) => s.blockDescriptorsBySession[s.activeSessionId] ?? EMPTY_DESCRIPTORS
  );
  const diffs = useSlice((s) => s.diffs);
  const inThread = useSlice((s) =>
    s.projects.some((p) => p.id === s.activeProjectId && p.mainSessionId !== s.activeSessionId)
  );
  if (!inThread) return summarizeSessionDiffStats(descriptors);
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
  const hasDiff = diffStats.files > 0 && (diffStats.added > 0 || diffStats.deleted > 0);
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

export function ComposerPortalDock({
  nativeApproval = false,
}: {
  readonly nativeApproval?: boolean;
}) {
  const { t } = useI18n();
  const interrupted = useSlice(
    (s) => s.sessions.find((item) => item.id === s.activeSessionId)?.latestRun?.status === "unknown"
  );
  const reviewing = useSlice((s) => Boolean(s.composerReview));
  const pendingApproval = useSlice(selectPendingSessionApproval);
  const concurrent = useSlice(selectConcurrentSessionApproval);
  const pendingUserInput = useSlice((s) => s.pendingUserInputBySession[s.activeSessionId]);
  const rateLimitHit = useSlice((s) => s.rateLimitHitBySession[s.activeSessionId]);
  const proposedPlanBlockId = useSlice(selectProposedPlanBlockId);

  let content = <LiveProgressPillsBar />;
  if (proposedPlanBlockId) content = <PortalPlanCtaCard blockId={proposedPlanBlockId} />;
  if (rateLimitHit) content = <PortalRateLimitCard hit={rateLimitHit} />;
  if (pendingUserInput) content = <PortalUserInputCard prompt={pendingUserInput} />;
  if (interrupted)
    content = (
      <output className="px-3 py-2 text-xs text-muted-foreground">
        {t("thread.interruptedRun")}
      </output>
    );
  if (reviewing) content = <ActiveSendReview />;
  if (pendingApproval && !nativeApproval)
    content = (
      <div className="flex flex-col gap-1.5">
        {concurrent && <PortalApprovalCard key={concurrent.id} approval={concurrent} />}
        <PortalApprovalCard key={pendingApproval.id} approval={pendingApproval} />
      </div>
    );

  return (
    <div
      data-above-composer-portal="true"
      className="solir-thread-column max-h-[42dvh] overflow-y-auto overscroll-contain pb-1.5 empty:hidden"
    >
      {content}
    </div>
  );
}
