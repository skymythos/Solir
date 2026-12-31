import { Clock, History, X, Zap } from "lucide-react";
import type {
  AutomationRunHistorySummary,
  AutomationRunRecordItem,
  AutomationSummary,
  AutomationTriggerKindName,
  WorkspaceProject,
} from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

export const historyPageSize = 20;

export const AUTOMATION_TRIGGER_LABEL_KEY: Readonly<Record<AutomationTriggerKindName, MessageKey>> =
  {
    manual: "automation.triggerManual",
    cron: "automation.triggerCron",
    one_shot: "automation.triggerOneShot",
    git: "automation.triggerGit",
    file: "automation.triggerFile",
    im: "automation.triggerIm",
  };

export const AUTOMATION_TRIGGER_OPTIONS: ReadonlyArray<AutomationTriggerKindName> = [
  "manual",
  "cron",
  "one_shot",
  "git",
  "file",
  "im",
];

export function normalizeTriggerKind(raw: string | undefined): AutomationTriggerKindName {
  if (raw && Object.hasOwn(AUTOMATION_TRIGGER_LABEL_KEY, raw)) {
    return raw as AutomationTriggerKindName;
  }
  return "manual";
}

function resolveProjectLabel(
  projectId: string | undefined,
  projects: readonly WorkspaceProject[],
  workspaceLabel: string
): string {
  if (!projectId) return workspaceLabel;
  return projects.find((p) => p.id === projectId)?.name ?? projectId;
}

export function AutomationCardMeta(props: {
  readonly item: AutomationSummary;
  readonly projects: readonly WorkspaceProject[];
}) {
  const { item, projects } = props;
  const { t } = useI18n();
  const triggerKind = normalizeTriggerKind(item.triggerKind);
  const projectLabel = resolveProjectLabel(
    item.projectId,
    projects,
    t("automation.workspaceScope")
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      <Badge variant="default">
        <Zap className="size-3" />
        <span>{t(AUTOMATION_TRIGGER_LABEL_KEY[triggerKind])}</span>
      </Badge>
      {item.precheckCmd && (
        <Badge variant="secondary" title={item.precheckCmd}>
          {t("automation.precheckBadge")}
        </Badge>
      )}
      <span className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-secondary/50 px-2 py-0.5 font-mono text-foreground">
        <Clock className="size-3 text-muted-foreground" />
        <span>{item.schedule}</span>
      </span>
      <span className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-secondary/50 px-2 py-0.5 text-foreground">
        <CliBrandIcon cliId={item.toolId} className="size-3 shrink-0" />
        <span>{resolveCliDisplayName(item.toolId)}</span>
      </span>
      <Badge variant="outline">{projectLabel}</Badge>
    </div>
  );
}

const RUN_STATUS_BADGE: Readonly<
  Record<
    AutomationRunRecordItem["status"],
    { readonly variant: BadgeVariant; readonly labelKey: MessageKey }
  >
> = {
  dispatched: { variant: "ok", labelKey: "automation.statusDispatched" },
  skipped_precheck: { variant: "secondary", labelKey: "automation.statusSkippedPrecheck" },
  deferred_wake_settle: { variant: "warn", labelKey: "automation.statusDeferredWake" },
  deferred_concurrency: { variant: "warn", labelKey: "automation.statusDeferredConcurrency" },
  failed: { variant: "destructive", labelKey: "automation.statusFailed" },
};

function AutomationRunRow({ run }: { readonly run: AutomationRunRecordItem }) {
  const { t } = useI18n();
  const statusMeta = RUN_STATUS_BADGE[run.status];
  const triggerLabel = t(AUTOMATION_TRIGGER_LABEL_KEY[run.triggerKind]);
  const precheckSummary = `${t("automation.precheckBadge")} · ${run.precheckExitCode}`;

  return (
    <div
      data-testid={`solir-automation-run-${run.runId}`}
      className="space-y-1.5 rounded-xl border border-border/80 bg-secondary/25 px-3 py-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={statusMeta.variant}>{t(statusMeta.labelKey)}</Badge>
          <Badge variant="outline">{triggerLabel}</Badge>
          <Badge variant="outline">{precheckSummary}</Badge>
        </div>
        <span className="font-mono text-[10.5px] text-muted-foreground">{run.startedAt}</span>
      </div>
      {run.precheckOutput && (
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-border/70 bg-card/80 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
          {run.precheckOutput}
        </pre>
      )}
    </div>
  );
}

export function AutomationRunHistoryDrawer(props: {
  readonly automation: AutomationSummary;
  readonly summary: AutomationRunHistorySummary | undefined;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const runs = props.summary?.runs ?? [];

  return (
    <div
      data-testid="solir-automation-history-drawer"
      className="space-y-3 rounded-2xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <History className="size-4 shrink-0 text-primary" />
          <h2 className="font-sans text-sm font-semibold text-foreground">
            {t("automation.historyTitle")}
          </h2>
          <Badge variant="outline" className="truncate">
            {props.automation.name}
          </Badge>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t("common.close")}
          onClick={props.onClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      {runs.length === 0 && (
        <div className="rounded-xl border border-dashed border-border bg-secondary/20 px-4 py-5 text-center text-xs text-muted-foreground">
          {t("automation.historyEmpty")}
        </div>
      )}
      {runs.length > 0 && (
        <div className="space-y-2">
          {runs.map((run) => (
            <AutomationRunRow key={run.runId} run={run} />
          ))}
        </div>
      )}
    </div>
  );
}
