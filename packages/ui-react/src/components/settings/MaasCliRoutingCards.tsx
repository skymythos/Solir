import { Loader2, Search } from "lucide-react";
import type { CLIRoutingConfig, CLIRuntimeInfo, MaasProviderSummary } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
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

interface InstallSubtitleInput {
  readonly installed: boolean;
  readonly discoveryEnabled: boolean;
  readonly activeProv: MaasProviderSummary | undefined;
  readonly assignedCount: number;
  readonly t: TranslateFn;
}

function resolveInstallSubtitle(input: InstallSubtitleInput): string {
  const { installed, discoveryEnabled, activeProv, assignedCount, t } = input;
  let base = t("maas.notInstalled");
  if (installed) {
    base = t("maas.installed");
  } else if (!discoveryEnabled) {
    base = t("maas.discoveryOff");
  }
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
  readonly discoveryEnabled: boolean;
  readonly cfg: CLIRoutingConfig | undefined;
  readonly providers: readonly MaasProviderSummary[];
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const busyAction = useSlice((s) => s.maasBusyAction);
  const { meta, cliInfo, discoveryEnabled, cfg, providers } = props;
  const activeProv = resolveActiveProvider(cfg, providers);
  const assignedModels = activeProv?.cliAssignments[meta.id] ?? [];
  const modeVal = resolveModeValue(activeProv);
  const switching = busyAction === `routing:${meta.id}`;
  const subtitle = resolveInstallSubtitle({
    installed: Boolean(cliInfo?.found),
    discoveryEnabled,
    activeProv,
    assignedCount: assignedModels.length,
    t,
  });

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
  const dispatch = useDispatch();
  const { t } = useI18n();
  const maas = useSlice((s) => s.maas);
  const clis = useSlice((s) => s.clis);
  const allowPathScan = useSlice((s) => s.sandbox?.discovery.allowPathScan ?? false);

  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-foreground">{t("maas.routingTitle")}</h3>
        {!allowPathScan && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 rounded-full px-3 text-xs"
            onClick={() =>
              void dispatch({
                kind: "sandbox.setDiscovery",
                allowPathScan: true,
                allowAuthCheck: true,
              })
            }
          >
            <Search className="size-3" />
            {t("maas.enableDiscoveryAction")}
          </Button>
        )}
      </div>
      <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {ASSISTANT_SPECS.map((meta) => (
          <AssistantRoutingRow
            key={meta.id}
            meta={meta}
            cliInfo={clis.find((c) => c.id === meta.id)}
            discoveryEnabled={allowPathScan}
            cfg={maas.cliRouting[meta.id]}
            providers={maas.providers}
          />
        ))}
      </div>
    </section>
  );
}
