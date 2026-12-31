import { useRef, useState } from "react";
import { decisionServices as services } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { useSlice, useStaveGraph } from "../../../primitives/StaveContext";
import { Button } from "../../ui/button";
import { Input } from "../../ui/primitives";
import { generateMaasProviderId } from "./MaasGatewayForm";
import { decisionProviders, type Provider } from "./decisionOptions";

export const selectorClass =
  "h-7 max-w-full rounded-lg border border-border bg-card px-2 text-xs text-foreground disabled:opacity-60";

interface ProviderEditor {
  id: string;
  existing?: Provider;
  close: () => void;
}

export function DecisionProvider({ id: selected, existing, close }: ProviderEditor) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const [service, setService] = useState(existing?.service ?? services[0]!);
  const reconnect = selected !== "new";
  const changed = reconnect && existing?.service !== service;
  const [token] = useState(generateMaasProviderId);
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const clear = () => {
    if (input.current) input.current.value = "";
    setFilled(false);
  };
  const [failed, setFailed] = useState(false);
  const connect = async () => {
    const value = input.current?.value.trim();
    if (!value || changed) return;
    clear();
    setFailed(false);
    const id = existing?.id ?? "decision-" + service.id + "-" + token;
    await graph.dispatcher.dispatch({
      kind: "maas.connectDecisionProvider",
      providerId: id,
      service: service.id,
      reconnect,
      value,
    });
    if (graph.getState().maas.providers.some((p) => p.id === id && p.hasApiKey)) return close();
    setFailed(true);
  };
  return (
    <fieldset className="space-y-2 rounded-xl bg-muted/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <select
          data-testid="decision-service"
          className={selectorClass}
          aria-label={t("decision.provider")}
          value={service.id}
          disabled={reconnect}
          onChange={(e) => {
            clear();
            setFailed(false);
            setService(services.find((s) => s.id === e.target.value)!);
          }}
        >
          {services.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <Input
          type="password"
          className="h-7 min-w-32 flex-1 text-xs"
          autoComplete="off"
          data-testid="decision-key"
          aria-label={t("decision.key")}
          placeholder={t("decision.key")}
          ref={input}
          disabled={changed}
          onChange={(e) => setFilled(!!e.target.value.trim())}
        />
        <Button size="sm" variant="ghost" onClick={close}>
          {t("maas.cancelEditBtn")}
        </Button>
        <Button
          data-testid="decision-connect"
          size="sm"
          disabled={!filled || changed}
          onClick={() => void connect()}
        >
          {t("decision.connect")}
        </Button>
      </div>
      <p className="break-all text-xs text-muted-foreground">
        {service.origin}
        {service.version} · {t("decision.vault")}
      </p>
      {existing && <p className="text-muted-foreground">{t("decision.restoring")}</p>}
      {changed && (
        <p role="alert" className="text-destructive">
          {t("decision.staleProvider")}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {t("decision.connectFailed")}
        </p>
      )}
    </fieldset>
  );
}

export function DecisionServices({
  select,
  editing,
}: {
  select: (id: string) => void;
  editing: boolean;
}) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const [confirm, setConfirm] = useState("");
  const maas = useSlice((s) => s.maas);
  const providers = decisionProviders(maas);
  return maas.providers
    .filter((p) => p.connectorType === "decision")
    .map((p) => (
      <div key={p.id} className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{p.name}</span>
        {!p.hasApiKey && <span className="text-muted-foreground">{t("decision.missingKey")}</span>}
        {!editing &&
          !confirm &&
          !p.hasApiKey &&
          providers.some(
            (item) => item.id === p.id && p.id.startsWith("decision-" + item.service.id + "-")
          ) && (
            <Button
              size="sm"
              variant="outline"
              data-testid="decision-reconnect"
              onClick={() => select(p.id)}
            >
              {t("decision.reconnect")}
            </Button>
          )}
        {confirm === p.id && (
          <span className="text-muted-foreground">{t("decision.removeHint")}</span>
        )}
        {confirm === p.id && (
          <Button size="sm" variant="ghost" onClick={() => setConfirm("")}>
            {t("maas.cancelEditBtn")}
          </Button>
        )}
        <Button
          size="sm"
          className="ml-auto text-destructive"
          disabled={editing}
          data-testid="decision-remove"
          variant="ghost"
          onClick={() => {
            if (confirm !== p.id) return setConfirm(p.id);
            setConfirm("");
            void graph.dispatcher.dispatch({ kind: "maas.deleteProvider", providerId: p.id });
          }}
        >
          {t("maas.deleteBtn")}
        </Button>
      </div>
    ));
}
