import { Loader2, Search } from "lucide-react";
import type { CLIRoutingConfig, MaasProviderSummary, ToolEntrySummary } from "@solir/protocol";
import { useI18n } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { CliBrandIcon } from "../../CliBrandIcon";
import { Button } from "../../ui/button";
import {
  DefaultModelSelect,
  ModeRoutingSelect,
  NativeOnlyAssistantControls,
  resolveInstallBaseText,
  type AssistantSpec,
} from "./MaasCliRoutingParts";

const ASSISTANT_SPECS: readonly AssistantSpec[] = [
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude Code" },
  { id: "agy", label: "Antigravity", nativeOnly: true },
  { id: "pi", label: "Pi" },
  { id: "dsh", label: "DeepSeek" },
];

function resolveActiveProvider(
  cfg: CLIRoutingConfig | undefined,
  providers: readonly MaasProviderSummary[]
): MaasProviderSummary | undefined {
  if (cfg?.mode !== "maas" || !cfg.providerId) return undefined;
  return providers.find((p) => p.id === cfg.providerId && p.enabled);
}

function resolveCellBorderClass(index: number, total: number): string {
  if (total <= 1) return "";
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

function resolveGridClass(total: number): string {
  if (total <= 1) {
    return "grid grid-cols-1 overflow-clip rounded-2xl border border-border/75 bg-card/85";
  }
  return "grid grid-cols-1 divide-y divide-border/55 overflow-clip rounded-2xl border border-border/75 bg-card/85 @[540px]:grid-cols-2 @[540px]:divide-y-0";
}

function AssistantIdentity(props: {
  readonly cliId: string;
  readonly label: string;
  readonly switching: boolean;
  readonly subtitle: string;
}) {
  const { cliId, label, switching, subtitle } = props;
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
          <span className="size-1.5 shrink-0 rounded-full bg-[var(--ok)]" aria-hidden="true" />
          <span className="truncate">{subtitle}</span>
        </div>
      </div>
    </div>
  );
}

function AssistantRoutingAction(props: {
  readonly meta: AssistantSpec;
  readonly toolInfo: ToolEntrySummary | undefined;
  readonly activeProv: MaasProviderSummary | undefined;
  readonly providers: readonly MaasProviderSummary[];
  readonly busy: boolean;
}) {
  const { meta, toolInfo, activeProv, providers, busy } = props;
  if (meta.nativeOnly) {
    return <NativeOnlyAssistantControls meta={meta} toolInfo={toolInfo} />;
  }
  return (
    <ModeRoutingSelect meta={meta} activeProv={activeProv} providers={providers} busy={busy} />
  );
}

function AssistantRoutingCell(props: {
  readonly meta: AssistantSpec;
  readonly toolInfo: ToolEntrySummary | undefined;
  readonly discoveryEnabled: boolean;
  readonly cfg: CLIRoutingConfig | undefined;
  readonly providers: readonly MaasProviderSummary[];
  readonly index: number;
  readonly total: number;
}) {
  const { t } = useI18n();
  const busyAction = useSlice((s) => s.maasBusyAction);
  const { meta, toolInfo, discoveryEnabled, cfg, providers, index, total } = props;
  const activeProv = resolveActiveProvider(cfg, providers);
  const assignedModels = activeProv?.cliAssignments[meta.id] ?? [];
  const switching = busyAction === `routing:${meta.id}`;
  const showDefaultModel = !meta.nativeOnly && Boolean(activeProv) && assignedModels.length > 0;
  const baseText = resolveInstallBaseText(true, discoveryEnabled, toolInfo, t);
  let subtitle = baseText;
  if (activeProv) {
    subtitle = `${baseText} · ${assignedModels.length} ${t("maas.assignedCount")}`;
  }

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
          switching={switching}
          subtitle={subtitle}
        />

        <AssistantRoutingAction
          meta={meta}
          toolInfo={toolInfo}
          activeProv={activeProv}
          providers={providers}
          busy={busyAction !== null}
        />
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
  const dispatch = useDispatch();
  const { t } = useI18n();
  const maas = useSlice((s) => s.maas);
  const clis = useSlice((s) => s.clis);
  const tools = useSlice((s) => s.tools);
  const allowPathScan = useSlice((s) => s.sandbox?.discovery.allowPathScan ?? false);

  const visibleItems = ASSISTANT_SPECS.flatMap((meta) => {
    const cliInfo = clis.find((c) => c.id === meta.id);
    const toolInfo = tools.find((tool) => tool.id === meta.id);
    if (!cliInfo?.found && !toolInfo?.installed) return [];
    return [{ meta, toolInfo }];
  });

  if (visibleItems.length === 0 && allowPathScan) return null;

  return (
    <section className="@container space-y-2">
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
      {visibleItems.length > 0 && (
        <div className={resolveGridClass(visibleItems.length)}>
          {visibleItems.map((item, idx) => (
            <AssistantRoutingCell
              key={item.meta.id}
              meta={item.meta}
              toolInfo={item.toolInfo}
              discoveryEnabled={allowPathScan}
              cfg={maas.cliRouting[item.meta.id]}
              providers={maas.providers.filter((p) => p.connectorType !== "decision")}
              index={idx}
              total={visibleItems.length}
            />
          ))}
        </div>
      )}
    </section>
  );
}
