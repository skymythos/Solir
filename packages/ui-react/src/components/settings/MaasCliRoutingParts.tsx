import { Sparkles } from "lucide-react";
import type { CLIRoutingConfig, MaasProviderSummary, ToolEntrySummary } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { resolveActiveOriginBadge } from "./HostCliDiscoveryParts";

export interface AssistantSpec {
  readonly id: string;
  readonly label: string;
  readonly nativeOnly?: boolean;
}

const FIRST_ASSIGNED = "__first__";

function normalizeAssignedModelChoice(next: string): string {
  if (next === FIRST_ASSIGNED) return "";
  return next;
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

export function resolveInstallBaseText(
  installed: boolean,
  discoveryEnabled: boolean,
  toolInfo: ToolEntrySummary | undefined,
  t: TranslateFn
): string {
  let origin = "";
  if (toolInfo) origin = resolveActiveOriginBadge(toolInfo);
  if (installed) {
    if (origin) return origin;
    return t("maas.installed");
  }
  if (toolInfo?.source === "desktop_bridge") {
    if (origin) return `${origin} · ${t("settings.hostCliDesktopBridgeBadge")}`;
    return t("settings.hostCliDesktopBridgeBadge");
  }
  if (!discoveryEnabled) return t("maas.discoveryOff");
  return t("maas.notInstalled");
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

export function NativeOnlyAssistantControls({
  meta,
  toolInfo,
}: {
  readonly meta: AssistantSpec;
  readonly toolInfo: ToolEntrySummary | undefined;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="flex flex-wrap items-center gap-2">
      {toolInfo?.source === "desktop_bridge" && (
        <Button
          type="button"
          size="sm"
          className="h-7 gap-1 px-2.5 text-xs"
          onClick={() =>
            void dispatch({
              kind: "tools.install",
              toolId: meta.id,
              method: "official_binary",
            })
          }
        >
          <Sparkles className="size-3" />
          {t("settings.hostCliInstallSandboxAgy")}
        </Button>
      )}
      <span className="rounded-md border border-border/75 bg-secondary/50 px-2.5 py-1 text-xs text-muted-foreground">
        {t("maas.modeNative")}
      </span>
    </div>
  );
}

export function MaasRoutingSelectControls(props: {
  readonly meta: AssistantSpec;
  readonly activeProv: MaasProviderSummary | undefined;
  readonly assignedModels: readonly string[];
  readonly cfg: CLIRoutingConfig | undefined;
  readonly providers: readonly MaasProviderSummary[];
  readonly busy: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { meta, activeProv, assignedModels, cfg, providers, busy } = props;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={resolveModeValue(activeProv)}
        disabled={busy}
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
  );
}
