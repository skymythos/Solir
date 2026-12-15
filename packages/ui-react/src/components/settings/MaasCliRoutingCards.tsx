import { Loader2 } from "lucide-react";
import type { CLIRoutingConfig, CLIRuntimeInfo, MaasProviderSummary } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { CliBrandIcon } from "../CliBrandIcon";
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

function resolveCellBorderClass(index: number, total: number): string {
  const classes: string[] = [];
  if (index % 2 === 0) {
    classes.push("@[540px]:border-r @[540px]:border-border/55");
  }
  let lastRowStart = total - 1;
  if (total % 2 === 0) {
    lastRowStart = total - 2;
  }
  if (index < lastRowStart) {
    classes.push("@[540px]:border-b @[540px]:border-border/55");
  }
  return classes.join(" ");
}

function resolveStatusDotClass(installed: boolean): string {
  if (installed) return "size-1.5 shrink-0 rounded-full bg-[var(--ok)]";
  return "size-1.5 shrink-0 rounded-full bg-muted-foreground/35";
}

function DefaultModelSelect(props: {
  readonly cliId: string;
  readonly cliLabel: string;
  readonly providerId: string;
  readonly assignedModels: readonly string[];
  readonly defaultModel: string;
  readonly disabled: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { cliId, cliLabel, providerId, assignedModels, defaultModel, disabled } = props;
  if (assignedModels.length === 0) return null;

  return (
    <Select
      value={defaultModel || FIRST_ASSIGNED}
      disabled={disabled}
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
      <SelectTrigger
        aria-label={`${cliLabel} default model`}
        className="h-7 w-full text-xs [&>span]:truncate"
      >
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

function AssistantIdentity(props: {
  readonly cliId: string;
  readonly label: string;
  readonly installed: boolean;
  readonly switching: boolean;
  readonly subtitle: string;
}) {
  const { cliId, label, installed, switching, subtitle } = props;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-secondary/50 text-foreground">
        <CliBrandIcon cliId={cliId} className="size-4 shrink-0" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium leading-tight text-foreground">
            {label}
          </span>
          {switching && <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight text-muted-foreground">
          <span className={resolveStatusDotClass(installed)} aria-hidden="true" />
          <span className="truncate">{subtitle}</span>
        </div>
      </div>
    </div>
  );
}

function AssistantRoutingCell(props: {
  readonly meta: (typeof ASSISTANT_SPECS)[number];
  readonly cliInfo: CLIRuntimeInfo | undefined;
  readonly cfg: CLIRoutingConfig | undefined;
  readonly providers: readonly MaasProviderSummary[];
  readonly index: number;
  readonly total: number;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const busyAction = useSlice((s) => s.maasBusyAction);
  const { meta, cliInfo, cfg, providers, index, total } = props;
  const activeProv = resolveActiveProvider(cfg, providers);
  const assignedModels = activeProv?.cliAssignments[meta.id] ?? [];
  const modeVal = resolveModeValue(activeProv);
  const switching = busyAction === `routing:${meta.id}`;
  const installed = Boolean(cliInfo?.found);
  const showDefaultModel = Boolean(activeProv) && assignedModels.length > 0;
  const subtitle = resolveInstallSubtitle(installed, activeProv, assignedModels.length, t);

  return (
    <article
      className={cn(
        "flex flex-col justify-start gap-2 px-3.5 py-2.5 transition-colors hover:bg-foreground/[0.02]",
        resolveCellBorderClass(index, total)
      )}
    >
      <div className="flex items-center justify-between gap-2.5">
        <AssistantIdentity
          cliId={meta.id}
          label={meta.label}
          installed={installed}
          switching={switching}
          subtitle={subtitle}
        />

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
          <SelectTrigger
            aria-label={`${meta.label} routing mode`}
            className="h-7 w-[124px] shrink-0 text-xs [&>span]:truncate"
          >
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
      </div>

      {showDefaultModel && activeProv && (
        <DefaultModelSelect
          cliId={meta.id}
          cliLabel={meta.label}
          providerId={activeProv.id}
          assignedModels={assignedModels}
          defaultModel={cfg?.defaultModel ?? ""}
          disabled={busyAction !== null}
        />
      )}
    </article>
  );
}

export function MaasCliRoutingCards() {
  const { t } = useI18n();
  const maas = useSlice((s) => s.maas);
  const clis = useSlice((s) => s.clis);

  return (
    <section className="@container space-y-2">
      <h3 className="text-[13px] font-semibold text-foreground">{t("maas.routingTitle")}</h3>
      <div className="grid grid-cols-1 divide-y divide-border/55 overflow-clip rounded-2xl border border-border/75 bg-card/85 @[540px]:grid-cols-2 @[540px]:divide-y-0">
        {ASSISTANT_SPECS.map((meta, idx) => (
          <AssistantRoutingCell
            key={meta.id}
            meta={meta}
            cliInfo={clis.find((c) => c.id === meta.id)}
            cfg={maas.cliRouting[meta.id]}
            providers={maas.providers}
            index={idx}
            total={ASSISTANT_SPECS.length}
          />
        ))}
      </div>
    </section>
  );
}
