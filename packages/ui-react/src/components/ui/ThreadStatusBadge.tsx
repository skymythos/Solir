import { turnStatus } from "@solir/protocol";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n";
import { Badge } from "./badge";
import type {
  EnrichedThreadItem,
  KanbanColumnId,
  ThreadFilterCategory,
} from "../../lib/threadOverviewModel";

const attentionClass = "border-amber-500/40 text-amber-700 dark:text-amber-300";
const THREAD_STATUS_CONFIG: Readonly<Record<string, { labelKey: MessageKey; className: string }>> =
  {
    stopping: { labelKey: "thread.stopping", className: "border-border text-muted-foreground" },
    inspect: { labelKey: "threads.inspect", className: attentionClass },
    unknown: { labelKey: "threads.inspect", className: attentionClass },
    no_changes: {
      labelKey: "threads.noChanges",
      className: "border-destructive/40 text-destructive",
    },
    review: { labelKey: "threads.needsReview", className: "border-primary/40 text-primary" },
    verified: {
      labelKey: "threads.verifiedLocal",
      className: "border-emerald-500/40 text-emerald-600",
    },
    pending: { labelKey: "threads.pending", className: "border-border text-muted-foreground" },
    waiting_approval: {
      labelKey: "projectTabs.statusWaitingApproval",
      className: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    },
    failed: {
      labelKey: "projectTabs.statusFailed",
      className: "border-destructive/40 bg-destructive/10 text-destructive",
    },
    stopped: {
      labelKey: "projectTabs.statusStopped",
      className: "border-border text-muted-foreground",
    },
    interrupted: {
      labelKey: "projectTabs.statusInterrupted",
      className: "border-amber-500/40 text-amber-600",
    },
  } as const;

export const COLUMN_META: Readonly<
  Record<
    KanbanColumnId,
    {
      readonly labelKey: MessageKey;
      readonly dotClass: string;
      readonly badgeClass: string;
    }
  >
> = {
  attention: {
    labelKey: "projectOverview.filterAttention",
    dotClass: "bg-amber-500",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  running: {
    labelKey: "projectOverview.filterRunning",
    dotClass: "animate-pulse bg-emerald-500",
    badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  review: {
    labelKey: "projectOverview.filterReview",
    dotClass: "bg-primary",
    badgeClass: "border-primary/30 bg-primary/10 text-primary",
  },
  done: {
    labelKey: "projectOverview.filterDone",
    dotClass: "bg-muted-foreground/60",
    badgeClass: "border-border bg-secondary/70 text-muted-foreground",
  },
};

export const FILTER_LABEL_KEYS: Readonly<Record<ThreadFilterCategory, MessageKey>> = {
  all: "projectOverview.filterAll",
  attention: "projectOverview.filterAttention",
  running: "projectOverview.filterRunning",
  review: "projectOverview.filterReview",
  done: "projectOverview.filterDone",
  archived: "projectOverview.filterArchived",
};

export function ThreadStatusBadge({ status }: { readonly status: string }) {
  const { t } = useI18n();
  if (status === turnStatus.running) {
    return (
      <Badge variant="outline" className="gap-1 border-emerald-500/40 text-emerald-600">
        <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
        <span>{t("projectTabs.statusRunning")}</span>
      </Badge>
    );
  }
  const custom = Object.hasOwn(THREAD_STATUS_CONFIG, status) && THREAD_STATUS_CONFIG[status];
  if (custom) {
    return (
      <Badge variant="outline" className={custom.className}>
        {t(custom.labelKey)}
      </Badge>
    );
  }
  return <Badge variant="secondary">{t("projectTabs.statusDone")}</Badge>;
}

export function ThreadDiffSummaryPill({ item }: { readonly item: EnrichedThreadItem }) {
  const { t } = useI18n();
  if (!item.hasChanges) {
    return (
      <span className="font-mono text-[11px] text-muted-foreground">
        {t("projectOverview.cleanDiff")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
      {item.diffFileCount > 0 && (
        <span className="text-muted-foreground">
          {t("projectOverview.filesChanged", { count: item.diffFileCount })}
        </span>
      )}
      {(item.added > 0 || item.deleted > 0) && (
        <span>
          <span className="text-[var(--ok)]">+{item.added}</span>{" "}
          <span className="text-destructive">-{item.deleted}</span>
        </span>
      )}
      {item.diffFileCount === 0 && item.added === 0 && item.deleted === 0 && item.diffText && (
        <span className="truncate text-foreground/80">{item.diffText}</span>
      )}
    </span>
  );
}
