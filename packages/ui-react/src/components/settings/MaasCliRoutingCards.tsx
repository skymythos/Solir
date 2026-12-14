import { Loader2, Search } from "lucide-react";
import type {
  CLIRoutingConfig,
  CLIRuntimeInfo,
  MaasProviderSummary,
  ToolEntrySummary,
} from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  MaasRoutingSelectControls,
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

function AssistantRoutingRow(props: {
  readonly meta: AssistantSpec;
  readonly cliInfo: CLIRuntimeInfo | undefined;
  readonly toolInfo: ToolEntrySummary | undefined;
  readonly discoveryEnabled: boolean;
  readonly cfg: CLIRoutingConfig | undefined;
  readonly providers: readonly MaasProviderSummary[];
}) {
  const { t } = useI18n();
  const busyAction = useSlice((s) => s.maasBusyAction);
  const { meta, cliInfo, toolInfo, discoveryEnabled, cfg, providers } = props;
  const activeProv = resolveActiveProvider(cfg, providers);
  const assignedModels = activeProv?.cliAssignments[meta.id] ?? [];
  const switching = busyAction === `routing:${meta.id}`;
  const baseText = resolveInstallBaseText(
    Boolean(cliInfo?.found || toolInfo?.installed),
    discoveryEnabled,
    toolInfo,
    t
  );
  let subtitle = baseText;
  if (activeProv) {
    subtitle = `${baseText} · ${assignedModels.length} ${t("maas.assignedCount")}`;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">{meta.label}</span>
          {switching && <Loader2 className="size-3 animate-spin text-muted-foreground" />}
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>
      </div>

      {meta.nativeOnly && <NativeOnlyAssistantControls meta={meta} toolInfo={toolInfo} />}
      {!meta.nativeOnly && (
        <MaasRoutingSelectControls
          meta={meta}
          activeProv={activeProv}
          assignedModels={assignedModels}
          cfg={cfg}
          providers={providers}
          busy={busyAction !== null}
        />
      )}
    </div>
  );
}

export function MaasCliRoutingCards() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const maas = useSlice((s) => s.maas);
  const clis = useSlice((s) => s.clis);
  const tools = useSlice((s) => s.tools);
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
            toolInfo={tools.find((tool) => tool.id === meta.id)}
            discoveryEnabled={allowPathScan}
            cfg={maas.cliRouting[meta.id]}
            providers={maas.providers}
          />
        ))}
      </div>
    </section>
  );
}
