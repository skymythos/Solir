import { useState } from "react";
import { Download, ExternalLink, FolderSearch, Lock, RefreshCw, UploadCloud } from "lucide-react";
import type {
  ConnectorClusterProfileSummary,
  ConnectorMaterialItemSummary,
  ConnectorMaterialsExportReceipt,
  ConnectorMaterialsPushReceipt,
  ConnectorMaterialsScanSummary,
} from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  ConnectorMaterialsList,
  isMaterialSelected,
  type MaterialCategoryFilter,
} from "./ConnectorMaterialsList";

function collectSelectedMaterialIds(
  items: readonly ConnectorMaterialItemSummary[],
  overrides: Readonly<Record<string, boolean>>
): string[] {
  const selected: string[] = [];
  for (const item of items) {
    if (isMaterialSelected(item, overrides)) selected.push(item.id);
  }
  return selected;
}

function DiscoveryGrantPrompt({ busy, onGrant }: { busy: boolean; onGrant: () => void }) {
  const { t } = useI18n();
  return (
    <div className="space-y-2.5 rounded-xl border border-border/80 bg-secondary/40 p-3.5">
      <div className="flex items-start gap-2.5">
        <FolderSearch className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="space-y-1">
          <div className="text-xs font-medium text-foreground">
            {t("connector.materialsPermissionTitle")}
          </div>
          <p className="text-xs text-muted-foreground">{t("connector.materialsPermissionDesc")}</p>
        </div>
      </div>
      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={busy} onClick={onGrant}>
          {t("connector.materialsGrantAndScanAction")}
        </Button>
      </div>
    </div>
  );
}

function MaterialsReceipts({
  pushReceipt,
  exportReceipt,
}: {
  pushReceipt: ConnectorMaterialsPushReceipt | null;
  exportReceipt: ConnectorMaterialsExportReceipt | null;
}) {
  const { t } = useI18n();
  return (
    <>
      {pushReceipt !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 p-3 text-xs">
          <div className="space-y-0.5">
            <div className="font-medium text-foreground">
              {t("connector.materialsPushReceiptTitle")}
            </div>
            <div className="font-mono text-[11px] text-muted-foreground">
              {pushReceipt.stagingId} · {pushReceipt.deviceName} · {pushReceipt.itemCount}
            </div>
          </div>
          {pushReceipt.confirmUrl && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => window.open(pushReceipt.confirmUrl, "_blank", "noopener,noreferrer")}
            >
              <ExternalLink className="mr-1.5 size-3.5" />
              {t("connector.materialsConfirmInHarnessAction")}
            </Button>
          )}
        </div>
      )}
      {exportReceipt !== null && (
        <div className="rounded-xl border border-border bg-secondary/40 p-3 text-xs">
          <div className="font-medium text-foreground">
            {t("connector.materialsExportReceiptTitle")}
          </div>
          <div className="truncate font-mono text-[11px] text-muted-foreground">
            {exportReceipt.filePath} ({exportReceipt.itemCount} · {exportReceipt.sizeBytes} B)
          </div>
        </div>
      )}
    </>
  );
}

function MaterialsScanBody({
  scan,
  activeFilter,
  overrides,
  selectedIds,
  busy,
  pushDisabled,
  onSelectFilter,
  onToggleItem,
  onExportZip,
  onPush,
}: {
  scan: ConnectorMaterialsScanSummary;
  activeFilter: MaterialCategoryFilter;
  overrides: Readonly<Record<string, boolean>>;
  selectedIds: readonly string[];
  busy: boolean;
  pushDisabled: boolean;
  onSelectFilter: (next: MaterialCategoryFilter) => void;
  onToggleItem: (item: ConnectorMaterialItemSummary) => void;
  onExportZip: () => void;
  onPush: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3">
      {scan.totalScrubbedKeys > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          <Lock className="size-3.5 shrink-0" />
          <span>{t("connector.materialsScrubbedBanner")}</span>
        </div>
      )}
      <ConnectorMaterialsList
        items={scan.items}
        activeFilter={activeFilter}
        overrides={overrides}
        onSelectFilter={onSelectFilter}
        onToggleItem={onToggleItem}
      />
      {scan.warnings.length > 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          {scan.warnings.join(" ")}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="text-xs text-muted-foreground">
          {selectedIds.length} / {scan.items.length} {t("connector.materialsSelectedCountSuffix")}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || selectedIds.length === 0}
            onClick={onExportZip}
          >
            <Download className="mr-1.5 size-3.5" />
            {t("connector.materialsExportZipAction")}
          </Button>
          <Button type="button" size="sm" disabled={pushDisabled} onClick={onPush}>
            <UploadCloud className="mr-1.5 size-3.5" />
            {t("connector.materialsPushAction")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function computeMaterialsCardFlags(input: {
  readonly allowPathScan: boolean;
  readonly scan: ConnectorMaterialsScanSummary | null;
  readonly activeCluster: ConnectorClusterProfileSummary | null;
  readonly busy: boolean;
  readonly selectedCount: number;
}) {
  let discoveryGranted = input.allowPathScan;
  if (input.scan !== null && !input.scan.discoveryGranted) discoveryGranted = false;
  const clusterDisabled =
    input.activeCluster === null || input.activeCluster.state === "disabled_workstation";
  const pushBlocked = input.busy || input.selectedCount === 0 || clusterDisabled;
  const showEmptyScan = discoveryGranted && input.scan === null;
  const showScanBody = discoveryGranted && input.scan !== null;
  return { discoveryGranted, pushBlocked, showEmptyScan, showScanBody };
}

export function ConnectorMaterialsSyncCard({
  activeCluster,
}: {
  activeCluster: ConnectorClusterProfileSummary | null;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const allowPathScan = useSlice((s) => s.sandbox?.discovery.allowPathScan ?? false);
  const scan = useSlice((s) => s.connectorMaterialsScan);
  const busy = useSlice((s) => s.connectorMaterialsBusy);
  const pushReceipt = useSlice((s) => s.connectorMaterialsPushReceipt);
  const exportReceipt = useSlice((s) => s.connectorMaterialsExportReceipt);
  const [activeFilter, setActiveFilter] = useState<MaterialCategoryFilter>("all");
  const [overrides, setOverrides] = useState<Readonly<Record<string, boolean>>>({});

  const selectedIds = collectSelectedMaterialIds(scan?.items ?? [], overrides);
  const clusterId = activeCluster?.clusterId;
  const flags = computeMaterialsCardFlags({
    allowPathScan,
    scan,
    activeCluster,
    busy,
    selectedCount: selectedIds.length,
  });

  const handleGrantDiscoveryAndScan = async () => {
    await dispatch({ kind: "sandbox.setDiscovery", allowPathScan: true, allowAuthCheck: false });
    await dispatch({ kind: "connector.scanMaterials", clusterId, includeSessions: true });
  };

  return (
    <div className="space-y-3 rounded-2xl border border-border/75 bg-card/85 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold text-foreground">{t("connector.materialsTitle")}</h3>
          <p className="text-xs text-muted-foreground">{t("connector.materialsDesc")}</p>
        </div>
        {flags.discoveryGranted && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              void dispatch({ kind: "connector.scanMaterials", clusterId, includeSessions: true })
            }
          >
            <RefreshCw className="mr-1.5 size-3.5" />
            {t("connector.materialsScanAction")}
          </Button>
        )}
      </div>
      {!flags.discoveryGranted && (
        <DiscoveryGrantPrompt busy={busy} onGrant={() => void handleGrantDiscoveryAndScan()} />
      )}
      {flags.showEmptyScan && (
        <div className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
          {t("connector.materialsNotScannedYet")}
        </div>
      )}
      {flags.showScanBody && scan && (
        <MaterialsScanBody
          scan={scan}
          activeFilter={activeFilter}
          overrides={overrides}
          selectedIds={selectedIds}
          busy={busy}
          pushDisabled={flags.pushBlocked}
          onSelectFilter={setActiveFilter}
          onToggleItem={(item) =>
            setOverrides((prev) => ({
              ...prev,
              [item.id]: !isMaterialSelected(item, prev),
            }))
          }
          onExportZip={() =>
            void dispatch({ kind: "connector.exportMaterialsZip", clusterId, selectedIds })
          }
          onPush={() => void dispatch({ kind: "connector.pushMaterials", clusterId, selectedIds })}
        />
      )}
      <MaterialsReceipts pushReceipt={pushReceipt} exportReceipt={exportReceipt} />
    </div>
  );
}
