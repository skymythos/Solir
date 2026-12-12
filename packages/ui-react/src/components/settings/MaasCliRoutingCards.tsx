import { Loader2 } from "lucide-react";
import type { CLIRoutingConfig, CLIRuntimeInfo, MaasProviderSummary } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

const ASSISTANT_SPECS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude Code" },
  { id: "pi", label: "Pi" },
  { id: "dsh", label: "DeepSeek" },
];

const FIRST_ASSIGNED = "__first__";

function resolveActiveProvider(
  cfg: CLIRoutingConfig | undefined,
  providers: readonly MaasProviderSummary[]
): MaasProviderSummary | undefined {
  if (cfg?.mode !== "maas" || !cfg.providerId) return undefined;
  return providers.find((p) => p.id === cfg.providerId && p.enabled);
}

function normalizeAssignedModelChoice(next: string): string {
  if (next === FIRST_ASSIGNED) return "";
  return next;
}

function resolveInstallSubtitle(
  installed: boolean,
  activeProv: MaasProviderSummary | undefined,
  assignedCount: number,
  t: TranslateFn
): string {
  let base = t("maas.notInstalled");
  if (installed) base = t("maas.installed");
  if (!activeProv) return base;
  return `${base} · ${assignedCount} ${t("maas.assignedCount")}`;
}

function resolveRouteSelection(next: string): { mode: "maas" | "native"; providerId?: string } {
  if (next.startsWith("maas:")) {
    return { mode: "maas", providerId: next.slice(5) };
  }
  return { mode: "native", providerId: undefined };
}

function resolveModeValue(activeProv: MaasProviderSummary | undefined): string {
  if (activeProv) return `maas:${activeProv.id}`;
  return "native";
}

function DefaultModelSelect(props: {
  readonly cliId: string;
  readonly cliLabel: string;
  readonly providerId: string;
  readonly assignedModels: readonly string[];
  readonly defaultModel: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { cliId, cliLabel, providerId, assignedModels, defaultModel } = props;
  if (assignedModels.length === 0) return null;

  return (
    <Select
      value={defaultModel || FIRST_ASSIGNED}
      onValueChange={(next) => {
        void dispatch({
          kind: "maas.setCliRouting",
          cli: cliId,
          mode: "maas",
          providerId,
          defaultModel: normalizeAssignedModelChoice(next),
        });
      }}
    >
      <SelectTrigger aria-label={`${cliLabel} default model`} className="h-8 w-40 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={FIRST_ASSIGNED}>
          {t("maas.defaultModelLabel")}: {assignedModels[0]}
        </SelectItem>
        {assignedModels.map((m) => (
          <SelectItem key={m} value={m}>
            {m}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function AssistantRoutingRow(props: {
  readonly meta: (typeof ASSISTANT_SPECS)[number];
  readonly cliInfo: CLIRuntimeInfo | undefined;
  readonly cfg: CLIRoutingConfig | undefined;
  readonly providers: readonly MaasProviderSummary[];
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const busyAction = useSlice((s) => s.maasBusyAction);
  const { meta, cliInfo, cfg, providers } = props;
  const activeProv = resolveActiveProvider(cfg, providers);
  const assignedModels = activeProv?.cliAssignments[meta.id] ?? [];
  const modeVal = resolveModeValue(activeProv);
  const switching = busyAction === `routing:${meta.id}`;
  const subtitle = resolveInstallSubtitle(
    Boolean(cliInfo?.found),
    activeProv,
    assignedModels.length,
    t
  );

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">{meta.label}</span>
          {switching && <Loader2 className="size-3 animate-spin text-muted-foreground" />}
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={modeVal}
          disabled={busyAction !== null}
          onValueChange={(next) => {
            const parsed = resolveRouteSelection(next);
            void dispatch({
              kind: "maas.setCliRouting",
              cli: meta.id,
              mode: parsed.mode,
              providerId: parsed.providerId,
            });
          }}
        >
          <SelectTrigger aria-label={`${meta.label} routing mode`} className="h-8 w-40 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="native">{t("maas.modeNative")}</SelectItem>
            {providers
              .filter((p) => p.enabled)
              .map((p) => (
                <SelectItem key={p.id} value={`maas:${p.id}`}>
                  {p.name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>

        {activeProv && (
          <DefaultModelSelect
            cliId={meta.id}
            cliLabel={meta.label}
            providerId={activeProv.id}
            assignedModels={assignedModels}
            defaultModel={cfg?.defaultModel ?? ""}
          />
        )}
      </div>
    </div>
  );
}

export function MaasCliRoutingCards() {
  const { t } = useI18n();
  const maas = useSlice((s) => s.maas);
  const clis = useSlice((s) => s.clis);

  return (
    <section className="space-y-2.5">
      <h3 className="text-[13px] font-semibold text-foreground">{t("maas.routingTitle")}</h3>
      <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {ASSISTANT_SPECS.map((meta) => (
          <AssistantRoutingRow
            key={meta.id}
            meta={meta}
            cliInfo={clis.find((c) => c.id === meta.id)}
            cfg={maas.cliRouting[meta.id]}
            providers={maas.providers}
          />
        ))}
      </div>
    </section>
  );
}
