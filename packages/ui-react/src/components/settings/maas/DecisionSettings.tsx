import { useState } from "react";
import { ChevronDown, RefreshCw, Plus, Waypoints } from "lucide-react";
import { isLocalSession } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { useSlice, useStaveGraph } from "../../../primitives/StaveContext";
import { Button } from "../../ui/button";
import { DecisionProvider, DecisionServices, selectorClass } from "./DecisionProvider";
import { DecisionRow, scenarios } from "./DecisionRoutes";
import { DecisionEvidence, DecisionRepair } from "./DecisionEvidence";
import { decisionProviders, validRoute, withRoutes, type Provider } from "./decisionOptions";
import { usePolicy, useRepair, type Policy } from "./decisionDraft";

function PolicyEditor({ scope, policy }: { scope: string; policy: Policy }) {
  const { t } = useI18n();
  const { maas, draft, routes, stage } = policy;
  const { stale, global, grants, eligible, prMode } = useRepair(scope, policy);
  const providers = decisionProviders(maas);
  const invalid = !routes.every((route) => validRoute(route, providers));
  return (
    <>
      <p className="text-muted-foreground">{t("decision.explain")}</p>
      <div className="divide-y divide-border/70">
        {scenarios.map((scenario) => (
          <div key={scenario}>
            <DecisionRow
              scenario={scenario}
              project={!!scope}
              global={global.find((r) => r.scenario === scenario)}
              route={routes.find((r) => r.scenario === scenario)}
              providers={providers}
              update={(route) => stage({ routes: withRoutes(routes, route), repair: undefined })}
            />
            <DecisionEvidence
              global={!scope}
              stats={(maas.decisionStats ?? []).filter(
                (stat) => (!scope || stat.projectId === scope) && stat.scenario === scenario
              )}
            />
          </div>
        ))}
      </div>
      {scope && prMode === "active" && (
        <DecisionRepair
          grants={grants}
          current={draft?.repair}
          eligible={eligible}
          change={(repair) => stage({ repair })}
        />
      )}
      <p className="text-muted-foreground">
        {(scope && t("decision.projectNotice")) || t("decision.notice")}
      </p>
      <PolicyActions policy={policy} invalid={invalid} stale={!!stale} providers={providers} />
    </>
  );
}

function PolicyError({
  stale,
  failed,
  invalid,
}: {
  stale: boolean;
  failed: boolean;
  invalid: boolean;
}) {
  const { t } = useI18n();
  if (stale) return t("decision.stale");
  if (failed) return t("decision.failed");
  if (invalid) return t("decision.invalid");
  return null;
}

function PolicyActions({
  policy,
  invalid,
  stale,
  providers,
}: {
  policy: Policy;
  invalid: boolean;
  stale: boolean;
  providers: Provider[];
}) {
  const { t } = useI18n();
  const { draft, cancel, save, shadow, failed } = policy;
  const jev = providers.find((provider) => provider.ready && provider.service.id === "typesafe");
  return (
    <>
      {draft && (stale || invalid || failed) && (
        <p role="alert" className="text-destructive">
          <PolicyError stale={stale} failed={failed} invalid={invalid} />
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {jev && (
          <Button
            variant="outline"
            size="sm"
            data-testid="decision-jev"
            onClick={() => shadow(jev)}
          >
            {t("decision.jev")}
          </Button>
        )}
        {!providers.length && <span className="text-muted-foreground">{t("decision.empty")}</span>}
        <div className="ml-auto flex gap-2">
          {draft && (
            <Button variant="ghost" size="sm" data-testid="decision-cancel" onClick={cancel}>
              {t("maas.cancelEditBtn")}
            </Button>
          )}
          <Button
            size="sm"
            disabled={!draft || stale || invalid}
            data-testid="decision-save"
            onClick={() => void save()}
          >
            {t("decision.save")}
          </Button>
        </div>
      </div>
    </>
  );
}

function DecisionControls({
  adding,
  setAdding,
}: {
  adding?: string;
  setAdding: (id?: string) => void;
}) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const [scope, setScope] = useState("");
  const policy = usePolicy(scope);
  const projects = useSlice((s) => s.projects).filter(
    (p) => isLocalSession(p) && !p.clusterId && !p.remoteWorkspaceId
  );
  const missingKey = decisionProviders(policy.maas).find((p) => !p.ready && p.id === adding);
  const busy = useSlice((s) => s.maasBusyAction !== null);
  const missing = scope && !projects.some((p) => p.id === scope);
  return (
    <fieldset className="min-w-0 space-y-3 border-t border-border/70 pt-3" disabled={busy}>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className={selectorClass + " max-w-56"}
          aria-label={t("decision.scope")}
          data-testid="decision-scope"
          disabled={(!!policy.draft && !missing) || !!adding}
          value={scope}
          onChange={(e) => {
            policy.cancel();
            setScope(e.target.value);
          }}
        >
          <option value="">{t("decision.global")}</option>
          {missing && (
            <option value={scope} disabled>
              {t("decision.missing")}
            </option>
          )}
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <Button
          variant="ghost"
          size="sm"
          disabled={!!adding}
          data-testid="decision-refresh"
          onClick={() => void graph.dispatcher.dispatch({ kind: "maas.refreshDecisions" })}
        >
          <RefreshCw />
          {t("coordination.refresh")}
        </Button>
        {!adding && (
          <Button
            className="ml-auto"
            variant="outline"
            size="sm"
            data-testid="decision-add"
            onClick={() => setAdding("new")}
          >
            <Plus />
            {t("decision.add")}
          </Button>
        )}
      </div>
      <DecisionServices select={setAdding} editing={!!adding} />
      {adding && (
        <DecisionProvider
          key={adding}
          id={adding}
          existing={missingKey}
          close={() => setAdding(undefined)}
        />
      )}
      {!missing && !adding && <PolicyEditor scope={scope} policy={policy} />}
    </fieldset>
  );
}

export function DecisionSettings() {
  const { t } = useI18n();
  const [open, setOpen] = useState<boolean>();
  const [adding, setAdding] = useState<string>();
  const enabled = useSlice((s) =>
    s.maas.decisionPolicies?.some((p) => p.routes.some((r) => r.mode !== "off"))
  );
  return (
    <section
      data-testid="decision-settings"
      className="min-w-0 space-y-3 rounded-2xl border border-border/75 bg-card/85 p-4 text-xs"
    >
      <div className="flex items-center gap-3">
        <Waypoints className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 space-y-0.5">
          <h3 className="font-semibold">{t("decision.title")}</h3>
          <p className="text-muted-foreground">
            {(enabled && t("decision.configured")) || t("decision.summary")}
          </p>
        </div>
        <Button
          className="ml-auto"
          variant="outline"
          size="sm"
          aria-expanded={!!open}
          data-testid="decision-toggle"
          onClick={() => {
            setAdding(undefined);
            setOpen(!open);
          }}
        >
          {(open && t("decision.hide")) || t("decision.configure")}
          <ChevronDown className={(open && "rotate-180") || ""} />
        </Button>
      </div>
      {open !== undefined && (
        <div hidden={!open}>
          <DecisionControls adding={adding} setAdding={setAdding} />
        </div>
      )}
    </section>
  );
}
