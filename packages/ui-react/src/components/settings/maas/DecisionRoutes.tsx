import { useI18n, type TranslateFn } from "../../../i18n";
import { Input } from "../../ui/primitives";
import { selectorClass } from "./DecisionProvider";
import { changeMode, type Provider, type Route } from "./decisionOptions";

export const scenarios = ["routing", "pr_review", "context", "model_selection"] as const;
type Scenario = (typeof scenarios)[number];

function modeLabel(t: TranslateFn, mode: string) {
  if (mode === "shadow") return t("decision.shadow");
  if (mode === "active") return t("decision.active");
  return t("decision.off");
}

function scenarioText(t: TranslateFn, scenario: Scenario) {
  return {
    routing: t("decision.routing"),
    pr_review: t("decision.pr"),
    context: t("decision.context"),
    model_selection: t("decision.complexity"),
  }[scenario];
}

function inheritedMode(row: Row) {
  if (row.project) return "inherit";
  return "off";
}

function Inherited({ row }: { row: Row }) {
  if (row.route || !row.project || !row.global?.model) return null;
  return <span className="text-muted-foreground">{row.global.model}</span>;
}

interface Row {
  scenario: Scenario;
  route?: Route;
  global?: Route;
  project: boolean;
  providers: readonly Provider[];
  update: (route: Route) => void;
}

function ModelChoice({
  route,
  provider,
  update,
}: {
  route: Route;
  provider: Provider;
  update: Row["update"];
}) {
  const { t } = useI18n();
  const fields = {
    value: route.model,
    disabled: !provider.ready,
    "data-testid": "decision-model-" + route.scenario,
    "aria-label": t("decision.model"),
    className: selectorClass + " w-44",
  };
  if (provider.service.id === "typesafe")
    return (
      <Input
        {...fields}
        placeholder={provider.service.models[0]}
        onChange={(e) => update({ ...route, model: e.target.value })}
      />
    );
  return (
    <select {...fields} onChange={(e) => update({ ...route, model: e.target.value })}>
      {provider.service.models.map((model) => (
        <option key={model}>{model}</option>
      ))}
    </select>
  );
}

function Target({ row, route }: { row: Row; route: Route }) {
  const { t } = useI18n();
  const provider = row.providers.find((p) => p.id === route.providerId);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        className={selectorClass + " min-w-36 max-w-52"}
        data-testid={"decision-provider-" + route.scenario}
        aria-label={t("decision.provider")}
        value={provider?.id ?? ""}
        onChange={(e) =>
          row.update(
            changeMode(
              route.scenario,
              route.mode,
              row.providers.find((p) => p.id === e.target.value)
            )
          )
        }
      >
        {!provider && (
          <option value="" disabled>
            {t("decision.choose")}
          </option>
        )}
        {row.providers.map((p) => (
          <option key={p.id} value={p.id} disabled={!p.ready}>
            {p.name}
          </option>
        ))}
      </select>
      {provider && <ModelChoice route={route} provider={provider} update={row.update} />}
    </div>
  );
}

export function DecisionRow(row: Row) {
  const { t } = useI18n();
  const { scenario, route, global, providers, update, project } = row;
  const name = scenarioText(t, scenario);
  const change = (mode: string) => {
    if (route?.model && (mode === "shadow" || mode === "active")) return update({ ...route, mode });
    update(
      changeMode(
        scenario,
        mode,
        providers.find((p) => p.ready && p.id === global?.providerId) ??
          providers.find((p) => p.ready)
      )
    );
  };
  const defaultMode = inheritedMode(row);
  const canRoute = providers.some((p) => p.ready);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 py-2">
      <span className="font-medium">{name}</span>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Inherited row={row} />
        {route && route.mode !== "off" && <Target row={row} route={route} />}
        <select
          data-testid={"decision-mode-" + scenario}
          aria-label={name}
          className={selectorClass + " min-w-24"}
          value={route?.mode ?? defaultMode}
          onChange={(e) => change(e.target.value)}
        >
          {project && (
            <option value="inherit">
              {t("decision.inherit", { mode: modeLabel(t, global?.mode ?? "off") })}
            </option>
          )}
          <option value="off">{t("decision.off")}</option>
          <option value="shadow" disabled={!canRoute}>
            {t("decision.shadow")}
          </option>
          <option value="active" disabled={!canRoute}>
            {t("decision.active")}
          </option>
        </select>
      </div>
    </div>
  );
}
