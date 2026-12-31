import type { MaasDecisionStat, MaasRepairGrant } from "@solir/protocol";
import { useSlice } from "../../../primitives/StaveContext";
import { useI18n, type TranslateFn } from "../../../i18n";
import { selectorClass } from "./DecisionProvider";
import { repairId } from "./decisionOptions";
import { Button } from "../../ui/button";

function statusLabels(t: TranslateFn): Record<string, string> {
  return {
    unavailable: t("decision.result.unavailable"),
    stale: t("decision.result.stale"),
    saturated: t("decision.result.saturated"),
    interrupted: t("decision.result.interrupted"),
    abstained: t("decision.result.abstained"),
    would_reuse: t("decision.result.would_reuse"),
    coordinator: t("decision.result.coordinator"),
    rejected: t("decision.result.rejected"),
    reused: t("decision.result.reused"),
    failed_check: t("decision.result.failed_check"),
    would_repair: t("decision.result.would_repair"),
    discussion: t("decision.result.discussion"),
    accepted: t("decision.result.accepted"),
    suggested: t("decision.result.suggested"),
  };
}

export function DecisionEvidence({
  stats,
  global,
}: {
  stats: readonly MaasDecisionStat[];
  global: boolean;
}) {
  const projects = useSlice((s) => s.projects);
  const { t } = useI18n();
  if (!stats.length) return null;
  const labels = statusLabels(t);
  const recentCount = 4;
  const recent = stats.slice(-recentCount).toReversed();
  return (
    <div
      data-testid="decision-stats"
      className="space-y-1 pb-2 text-[11px] tabular-nums text-muted-foreground"
    >
      {recent.map((stat) => (
        <p
          key={JSON.stringify([
            stat.scenario,
            stat.model,
            stat.providerId,
            stat.mode,
            stat.projectId,
          ])}
        >
          {global && stat.projectId && (
            <span>
              {projects.find((p) => p.id === stat.projectId)?.name ?? t("decision.missing")} ·{" "}
            </span>
          )}
          {stat.model} · {(stat.mode === "shadow" && t("decision.shadow")) || t("decision.active")}{" "}
          ·{" "}
          {t("decision.stats", {
            observations: stat.observations,
            failed: stat.failed,
            abstained: stat.abstained,
          })}
          {!!stat.compared && (
            <span>
              {" "}
              · {t("decision.matches", { compared: stat.compared, matches: stat.matches })}
            </span>
          )}
          {labels[stat.lastStatus] && (
            <span>
              {" "}
              · {labels[stat.lastStatus]}{" "}
              {!!stat.lastLatencyMs && <span>· {stat.lastLatencyMs} ms</span>}
            </span>
          )}
        </p>
      ))}
    </div>
  );
}

function describe(grant: MaasRepairGrant) {
  const shortSha = 8;
  return grant.url + " · " + grant.headSha.slice(0, shortSha);
}

interface RepairProps {
  grants: readonly MaasRepairGrant[];
  eligible: readonly MaasRepairGrant[];
  current?: MaasRepairGrant;
  change: (next?: MaasRepairGrant) => void;
}

export function DecisionRepair({ grants, eligible, current, change }: RepairProps) {
  const { t } = useI18n();
  return (
    <div className="space-y-2 rounded-lg bg-muted/60 p-3">
      {grants.map((grant) => (
        <div key={repairId(grant)} className="flex flex-wrap items-center justify-between gap-2">
          <span className="break-all">
            {t("decision.granted")} · {describe(grant)}
          </span>
          <Button size="sm" variant="outline" onClick={() => change()}>
            {t("decision.revoke")}
          </Button>
        </div>
      ))}
      <label className="flex flex-wrap items-center justify-between gap-2">
        {t("decision.repair")}
        <select
          data-testid="decision-repair"
          className={selectorClass + " max-w-xs"}
          value={repairId(current)}
          onChange={(e) => change(eligible.find((item) => repairId(item) === e.target.value))}
        >
          <option value="">{t("decision.noRepair")}</option>
          {eligible.map((item) => (
            <option key={repairId(item)} value={repairId(item)}>
              {describe(item)}
            </option>
          ))}
        </select>
      </label>
      <p className="text-muted-foreground">{t("decision.repairHint")}</p>
    </div>
  );
}
