import { useState } from "react";
import { activeWorkspaceDir, type ResourceGroup } from "@solir/stave";
import { ChevronRight, ChevronDown, GitBranch, Folder, Monitor, ExternalLink } from "lucide-react";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { ResourceList, groupLabel } from "./ConversationResources";
import { useConversationResources } from "./useConversationResources";
import { GoalChip } from "../ConversationGoal";
import { PlanGoalCard, SubagentActivityDrawer } from "./OrchestrationStatusStrip";

const sourcePreviewCount = 4;
const outputPreviewCount = 3;

type SectionProps = { readonly group: ResourceGroup; readonly close?: () => void };

export function SummaryResources({ group, close }: SectionProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const resources = useConversationResources();
  const rows = resources[group];
  const dispatch = useDispatch();
  const open = () => {
    void dispatch({ kind: "ui.setWorkbenchTab", tab: group });
    close?.();
  };
  let Chevron = ChevronRight;
  if (expanded) Chevron = ChevronDown;
  if (!rows.length && !resources.earlier) return null;
  return (
    <section className="group/section border-t border-border/60 px-2 pt-1 pb-2">
      <div className="flex h-8 items-center gap-1">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 pl-1 text-[13px] font-medium"
        >
          <Chevron className="size-3.5 text-muted-foreground" />
          {t(groupLabel[group])}
          <span className="text-xs font-normal text-muted-foreground tabular-nums">
            {rows.length}
            {resources.earlier && "+"}
          </span>
        </button>
        <button
          type="button"
          title={t("activity.all")}
          aria-label={t(groupLabel[group])}
          onClick={open}
          className="flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          {t("activity.all")}
          <ExternalLink className="size-3" />
        </button>
      </div>
      {expanded && <ResourceList compact rows={rows.slice(0, sourcePreviewCount)} close={close} />}
      {expanded && !rows.length && (
        <button
          type="button"
          onClick={open}
          className="cursor-pointer px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t("activity.earlier")}
        </button>
      )}
    </section>
  );
}

export function RecentOutputs() {
  const { t } = useI18n();
  const { outputs } = useConversationResources();
  if (!outputs.length) return null;
  return (
    <section>
      <h3 className="mb-1 px-2 text-xs font-medium text-muted-foreground">
        {t("activity.recent")}
      </h3>
      <ResourceList rows={outputs.slice(0, outputPreviewCount)} compact />
    </section>
  );
}

export function SummaryPlan() {
  const plan = useSlice((s) => s.planGoalBySession[s.activeSessionId]);
  return (
    <div className="px-2">
      <GoalChip />
      {plan && plan.steps.length > 0 && <PlanGoalCard plan={plan} />}
    </div>
  );
}

export function SummaryAgents() {
  const agents = useSlice((s) => s.subagentsBySession[s.activeSessionId])?.filter(
    (agent) => !agent.proposal
  );
  if (!agents?.length) return null;
  return (
    <div className="px-2 pb-2">
      <SubagentActivityDrawer subagents={agents} />
    </div>
  );
}

export function EnvironmentDetails() {
  const { t } = useI18n();
  const dir = useSlice(activeWorkspaceDir);
  const session = useSlice((s) => s.sessions.find((x) => x.id === s.activeSessionId));
  const branch = useSlice((s) => s.gitStatus?.branch) || session?.branch;
  if (!session && !dir) return null;
  const environment = {
    local: t("connector.filterLocal"),
    remote: t("connector.filterRemote"),
    ssh: "SSH",
  };
  let runtime = "";
  if (session)
    runtime = [environment[session.executionEnv ?? "local"], session.cli, session.model]
      .filter(Boolean)
      .join(" · ");
  return (
    <details className="border-t border-border/60 p-3.5 text-xs text-muted-foreground" open>
      <summary className="cursor-pointer font-medium">{t("activity.environment")}</summary>
      {dir && (
        <div className="mt-2 flex items-center gap-2">
          <Folder className="size-3.5 shrink-0" />
          <span title={dir} className="truncate text-left">
            {dir}
          </span>
        </div>
      )}
      {branch && (
        <div className="mt-2 flex items-center gap-2">
          <GitBranch className="size-3.5 shrink-0" />
          <span className="truncate" title={branch}>
            {branch}
          </span>
        </div>
      )}
      {runtime && (
        <div className="mt-2 flex items-center gap-2">
          <Monitor className="size-3.5 shrink-0" />
          <span title={runtime} className="truncate">
            {runtime}
          </span>
        </div>
      )}
    </details>
  );
}
