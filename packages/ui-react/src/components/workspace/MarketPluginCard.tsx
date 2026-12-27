import { useState } from "react";
import { AlertTriangle, Download, Settings2, ShieldCheck, Trash2 } from "lucide-react";
import type { PluginConnectionStateName, PluginEntryItem } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/primitives";
import { MarketPluginConfigDialog } from "./MarketPluginConfigDialog";
import { PluginBrandIcon } from "./PluginBrandIcon";

const permissionPrefix = 16;

const PLUGIN_STATE_META: Readonly<
  Record<
    PluginConnectionStateName,
    { readonly key: MessageKey; readonly variant: "ok" | "warn" | "destructive" | "outline" }
  >
> = {
  connected: { key: "market.pluginStateConnected", variant: "ok" },
  connecting: { key: "market.pluginStateConnecting", variant: "warn" },
  unconfigured: { key: "market.pluginStateUnconfigured", variant: "outline" },
  disconnected: { key: "market.pluginStateDisconnected", variant: "outline" },
  auth_error: { key: "market.pluginStateAuthError", variant: "destructive" },
  error: { key: "market.pluginStateError", variant: "destructive" },
};

function resolvePendingCapabilities(plugin: PluginEntryItem): readonly string[] {
  const existing = new Set(plugin.capabilities);
  const added = plugin.pendingCapabilities.filter((cap) => !existing.has(cap));
  if (added.length > 0) return added;
  return plugin.pendingCapabilities;
}

function PluginUpdateBanner({ plugin }: { readonly plugin: PluginEntryItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  if (!plugin.updateGrowsAccess || !plugin.pendingUpdateVersion) {
    return null;
  }

  const pendingCapabilities = resolvePendingCapabilities(plugin);
  const handleReconsentUpdate = () => {
    void dispatch({
      kind: "plugins.update",
      pluginId: plugin.id,
      consentFingerprint: plugin.permissionFingerprint,
      reconsentApproved: true,
    });
  };

  return (
    <div
      data-testid={`solir-plugin-access-growth-${plugin.id}`}
      className="space-y-2 rounded-xl bg-[color-mix(in_srgb,var(--warn)_9%,transparent)] px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <AlertTriangle className="size-3.5 shrink-0 text-[var(--warn)]" />
          <span>{t("market.pluginAccessGrowthTitle")}</span>
        </div>
        <Badge variant="warn">{`v${plugin.pendingUpdateVersion}`}</Badge>
      </div>

      {pendingCapabilities.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-foreground/85">
          {pendingCapabilities.map((cap, idx) => (
            <span key={cap} className="inline-flex items-center gap-2">
              {idx > 0 && <span aria-hidden="true">·</span>}
              <span>{cap}</span>
            </span>
          ))}
        </div>
      )}

      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={handleReconsentUpdate}>
          {t("market.pluginReconsentApply")}
        </Button>
      </div>
    </div>
  );
}

function PluginCardActions({
  plugin,
  onOpenConfig,
}: {
  readonly plugin: PluginEntryItem;
  readonly onOpenConfig: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  if (!plugin.installed) {
    return (
      <Button
        type="button"
        size="sm"
        onClick={() =>
          void dispatch({
            kind: "plugins.install",
            pluginId: plugin.id,
            consentFingerprint: plugin.permissionFingerprint,
          })
        }
      >
        <Download className="size-3" />
        <span>{t("market.pluginInstall")}</span>
      </Button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      {plugin.configSchema.length > 0 && (
        <Button type="button" size="sm" variant="outline" onClick={onOpenConfig}>
          <Settings2 className="size-3" />
          <span>{t("market.pluginConfigure")}</span>
        </Button>
      )}
      <Switch
        aria-label={plugin.name}
        checked={plugin.enabled}
        onCheckedChange={(next) =>
          void dispatch({
            kind: "plugins.toggle",
            pluginId: plugin.id,
            enabled: next,
          })
        }
      />
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() =>
          void dispatch({
            kind: "plugins.remove",
            pluginId: plugin.id,
          })
        }
        className="text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="size-3" />
        <span>{t("market.pluginRemove")}</span>
      </Button>
    </div>
  );
}

function PluginRuntimeBadges({ plugin }: { readonly plugin: PluginEntryItem }) {
  const { t } = useI18n();
  if (!plugin.installed || !plugin.runtimeStatus) return null;
  const meta = PLUGIN_STATE_META[plugin.runtimeStatus.state];
  const toolCount = plugin.runtimeStatus.registeredTools.length;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant={meta.variant}>{t(meta.key)}</Badge>
      {plugin.runtimeStatus.accountLabel && (
        <Badge variant="secondary">{plugin.runtimeStatus.accountLabel}</Badge>
      )}
      {toolCount > 0 && (
        <Badge variant="outline">{t("market.pluginToolsCount", { count: toolCount })}</Badge>
      )}
    </div>
  );
}

function PluginFingerprintDetails({ fingerprint }: { readonly fingerprint: string }) {
  const { t } = useI18n();
  if (!fingerprint) {
    return <div />;
  }
  return (
    <details className="min-w-0 text-[11px] text-muted-foreground">
      <summary className="cursor-pointer select-none leading-7 text-[11px] text-muted-foreground/80 transition-colors hover:text-foreground">
        {t("market.pluginFingerprint")}
      </summary>
      <code className="mt-1 block font-mono text-[11px] text-foreground/80">{fingerprint}</code>
    </details>
  );
}

export function MarketPluginCard({ plugin }: { readonly plugin: PluginEntryItem }) {
  const { t } = useI18n();
  const [configOpen, setConfigOpen] = useState(false);
  const shortFingerprint = plugin.permissionFingerprint.slice(0, permissionPrefix);

  return (
    <div
      data-testid={`solir-plugin-card-${plugin.id}`}
      className="flex flex-col justify-between gap-4 rounded-2xl border border-border/80 bg-card p-4 transition-colors duration-150 hover:border-border-strong"
    >
      <div className="space-y-3">
        <div className="flex items-start gap-3">
          <PluginBrandIcon pluginId={plugin.id} size="md" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="truncate font-sans text-[14px] font-semibold tracking-[-0.01em] text-foreground">
              {plugin.name}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>{`v${plugin.version}`}</span>
              {plugin.author && <span aria-hidden="true">·</span>}
              {plugin.author && <span>{plugin.author}</span>}
              {plugin.signatureVerified && <span aria-hidden="true">·</span>}
              {plugin.signatureVerified && (
                <span
                  data-testid={`solir-plugin-verified-${plugin.id}`}
                  className="inline-flex items-center gap-1 text-[var(--ok)]"
                >
                  <ShieldCheck className="size-3" />
                  <span>{t("market.pluginVerified")}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        {plugin.description && (
          <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">
            {plugin.description}
          </p>
        )}

        <PluginRuntimeBadges plugin={plugin} />

        {plugin.capabilities.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {plugin.capabilities.map((cap) => (
              <span
                key={cap}
                className="rounded-md border border-border/60 bg-secondary/55 px-1.5 py-0.5 font-mono text-[10.5px] leading-4 text-muted-foreground"
              >
                {cap}
              </span>
            ))}
          </div>
        )}

        <PluginUpdateBanner plugin={plugin} />
      </div>

      <div className="flex items-start justify-between gap-3 border-t border-border/50 pt-3">
        <PluginFingerprintDetails fingerprint={shortFingerprint} />
        <div className="shrink-0">
          <PluginCardActions plugin={plugin} onOpenConfig={() => setConfigOpen(true)} />
        </div>
      </div>

      {configOpen && (
        <MarketPluginConfigDialog
          key={plugin.id}
          plugin={plugin}
          onClose={() => setConfigOpen(false)}
        />
      )}
    </div>
  );
}
