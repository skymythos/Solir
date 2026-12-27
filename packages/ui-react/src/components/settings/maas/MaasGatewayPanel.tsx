import { useState } from "react";
import { Pencil, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import type { MaasProviderSummary } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/primitives";
import { CopyableErrorBox } from "../../CopyableErrorBox";
import { ConnectorBadgeIcon } from "./MaasConnectorPresets";
import { MaasGatewayForm } from "./MaasGatewayForm";

function resolveSyncLabel(syncing: boolean, t: TranslateFn): string {
  if (syncing) return t("maas.loadingSync");
  return t("maas.syncBtn");
}

function resolveSpinClass(spinning: boolean): string {
  if (spinning) return "mr-1 size-3 animate-spin";
  return "mr-1 size-3";
}

function resolveProviderRowClass(selected: boolean): string {
  if (selected) {
    return "flex flex-col gap-2 bg-foreground/[0.045] px-4 py-3";
  }
  return "flex flex-col gap-2 px-4 py-3";
}

function formatEndpointLine(provider: MaasProviderSummary): string {
  const root = provider.rootUrl ?? provider.baseUrl;
  if (provider.maskedApiKey) return `${root} · ${provider.maskedApiKey}`;
  return root;
}

function ProviderRowActions(props: {
  readonly providerId: string;
  readonly enabled: boolean;
  readonly onEdit: () => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const busyAction = useSlice((s) => s.maasBusyAction);
  const { providerId, enabled, onEdit } = props;

  const isSyncing = busyAction === `sync:${providerId}`;
  const isResetting = busyAction === `reset:${providerId}`;
  const isBusy = busyAction !== null;

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
      <Switch
        aria-label={t("maas.enableLabel")}
        checked={enabled}
        disabled={isBusy}
        onCheckedChange={(checked) =>
          void dispatch({
            kind: "maas.setProviderEnabled",
            providerId,
            enabled: checked,
          })
        }
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
        disabled={isBusy}
        onClick={() => void dispatch({ kind: "maas.syncProvider", providerId })}
      >
        <RefreshCw className={resolveSpinClass(isSyncing)} />
        {resolveSyncLabel(isSyncing, t)}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
        disabled={isBusy}
        onClick={() =>
          void dispatch({ kind: "maas.syncProvider", providerId, resetAssignments: true })
        }
      >
        <RotateCcw className={resolveSpinClass(isResetting)} />
        {t("maas.resetAutoBtn")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-muted-foreground hover:text-foreground"
        aria-label={t("maas.editBtn")}
        disabled={isBusy}
        onClick={onEdit}
      >
        <Pencil className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-destructive hover:text-destructive"
        aria-label={t("maas.deleteBtn")}
        disabled={isBusy}
        onClick={() => void dispatch({ kind: "maas.deleteProvider", providerId })}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
}

function ProviderRow(props: {
  readonly provider: MaasProviderSummary;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onEdit: () => void;
}) {
  const { t } = useI18n();
  const { provider, selected, onSelect, onEdit } = props;

  return (
    <div className={cn(resolveProviderRowClass(selected))}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onSelect}
          className="min-w-0 flex-1 cursor-pointer text-left"
        >
          <div className="flex flex-wrap items-center gap-2">
            <ConnectorBadgeIcon
              type={provider.connectorType}
              rootUrl={provider.rootUrl}
              detectedKind={provider.detectedKind}
            />
            <span className="truncate text-[13px] font-medium text-foreground">
              {provider.name}
            </span>
            <span className="text-xs text-muted-foreground">
              {`${provider.models.length} ${t("maas.modelsCount")}`}
            </span>
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
            {formatEndpointLine(provider)}
          </div>
        </button>

        <ProviderRowActions providerId={provider.id} enabled={provider.enabled} onEdit={onEdit} />
      </div>

      {provider.lastSyncError && (
        <CopyableErrorBox
          error={provider.lastSyncError}
          testId="maas-provider-sync-error"
          copyTestId="maas-provider-copy-error"
        />
      )}
    </div>
  );
}

export function MaasGatewayPanel(props: {
  readonly providers: readonly MaasProviderSummary[];
  readonly selectedId: string;
  readonly onSelectId: (id: string) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<MaasProviderSummary | null>(null);
  const { providers, selectedId, onSelectId } = props;

  return (
    <section className="space-y-3">
      <MaasGatewayForm
        key={editing?.id ?? "new"}
        editing={editing}
        onCancelEdit={() => setEditing(null)}
      />

      {providers.length === 0 && (
        <p className="px-1 text-xs text-muted-foreground">{t("maas.emptyProviders")}</p>
      )}
      {providers.length > 0 && (
        <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
          {providers.map((p) => (
            <ProviderRow
              key={p.id}
              provider={p}
              selected={selectedId === p.id}
              onSelect={() => onSelectId(p.id)}
              onEdit={() => setEditing(p)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
