import { AlertTriangle, Download, ShieldCheck, Trash2 } from "lucide-react";
import type { PluginEntryItem } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/primitives";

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
      className="space-y-2 rounded-lg border border-[var(--warn)]/40 bg-[color-mix(in_srgb,var(--warn)_8%,transparent)] p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <AlertTriangle className="size-3.5 shrink-0 text-[var(--warn)]" />
          <span>{t("market.pluginAccessGrowthTitle")}</span>
        </div>
        <Badge variant="warn">{`v${plugin.pendingUpdateVersion}`}</Badge>
      </div>

      {pendingCapabilities.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {pendingCapabilities.map((cap) => (
            <Badge key={cap} variant="warn">
              {cap}
            </Badge>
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

function PluginCardActions({ plugin }: { readonly plugin: PluginEntryItem }) {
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
        variant="outline"
        onClick={() =>
          void dispatch({
            kind: "plugins.remove",
            pluginId: plugin.id,
          })
        }
      >
        <Trash2 className="size-3" />
        <span>{t("market.pluginRemove")}</span>
      </Button>
    </div>
  );
}

export function MarketPluginCard({ plugin }: { readonly plugin: PluginEntryItem }) {
  const { t } = useI18n();
  const shortFingerprint = plugin.permissionFingerprint.slice(0, 16);

  return (
    <div
      data-testid={`solir-plugin-card-${plugin.id}`}
      className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-3.5"
    >
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-sans text-xs font-semibold text-foreground">{plugin.name}</span>
              <Badge variant="outline">{`v${plugin.version}`}</Badge>
            </div>
            {plugin.author && (
              <div className="font-mono text-[11px] text-muted-foreground">{plugin.author}</div>
            )}
          </div>
          {plugin.signatureVerified && (
            <Badge variant="ok" data-testid={`solir-plugin-verified-${plugin.id}`}>
              <ShieldCheck className="size-3" />
              <span>{t("market.pluginVerified")}</span>
            </Badge>
          )}
        </div>

        {plugin.description && (
          <p className="text-xs leading-relaxed text-muted-foreground">{plugin.description}</p>
        )}

        {plugin.capabilities.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {plugin.capabilities.map((cap) => (
              <Badge key={cap} variant="secondary">
                {cap}
              </Badge>
            ))}
          </div>
        )}

        {shortFingerprint && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-secondary/35 px-2.5 py-1.5 text-[11px]">
            <span className="text-muted-foreground">{t("market.pluginFingerprint")}</span>
            <code className="font-mono text-foreground">{shortFingerprint}</code>
          </div>
        )}

        <PluginUpdateBanner plugin={plugin} />
      </div>

      <div className="flex items-center justify-end border-t border-border/70 pt-2.5">
        <PluginCardActions plugin={plugin} />
      </div>
    </div>
  );
}
