import { useState } from "react";
import { HardDrive, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  collectSelectedCategories,
  formatStorageBytes,
  isCategorySelected,
  StorageCategoryRow,
  StorageCleanupResultBanner,
  StorageMaintenanceOptions,
  type StorageCategory,
  type StorageScan,
} from "./StorageCleanupRows";

export { formatStorageBytes };

function resolveScanLabel(busy: boolean, t: TranslateFn): string {
  if (busy) return t("storageCleanup.scanning");
  return t("storageCleanup.scanButton");
}

function resolveCleanLabel(busy: boolean, t: TranslateFn): string {
  if (busy) return t("storageCleanup.cleaning");
  return t("storageCleanup.cleanSelected");
}

function StorageScanBody(props: {
  readonly scan: StorageScan;
  readonly overrides: Readonly<Record<string, boolean>>;
  readonly selectedBytes: number;
  readonly compactColdSessions: boolean;
  readonly rebuildSearchIndex: boolean;
  readonly busy: boolean;
  readonly canClean: boolean;
  readonly onToggleCategory: (cat: StorageCategory) => void;
  readonly onCompactChange: (next: boolean) => void;
  readonly onRebuildChange: (next: boolean) => void;
  readonly onClean: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-foreground/[0.04] px-3 py-2 text-xs">
        <span className="text-muted-foreground">{t("storageCleanup.totalFootprint")}</span>
        <div className="flex items-center gap-3">
          <span
            data-testid="solir-storage-total-bytes"
            className="font-mono font-semibold tabular-nums text-foreground"
          >
            {formatStorageBytes(props.scan.totalBytes)}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {t("storageCleanup.selectedReclaim", { size: formatStorageBytes(props.selectedBytes) })}
          </span>
        </div>
      </div>

      <div className="space-y-1.5">
        {props.scan.categories.map((cat) => (
          <StorageCategoryRow
            key={cat.id}
            category={cat}
            selected={isCategorySelected(cat, props.overrides)}
            disabled={props.busy}
            onToggle={() => props.onToggleCategory(cat)}
          />
        ))}
      </div>

      <StorageMaintenanceOptions
        compactColdSessions={props.compactColdSessions}
        rebuildSearchIndex={props.rebuildSearchIndex}
        disabled={props.busy}
        onCompactChange={props.onCompactChange}
        onRebuildChange={props.onRebuildChange}
      />

      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          disabled={!props.canClean}
          data-testid="solir-storage-clean-btn"
          onClick={props.onClean}
          className="h-7 gap-1.5 px-3 text-xs"
        >
          {props.busy && <Loader2 className="size-3 animate-spin" />}
          {!props.busy && <Trash2 className="size-3" />}
          <span>{resolveCleanLabel(props.busy, t)}</span>
        </Button>
      </div>
    </div>
  );
}

function StorageCleanupHeader({
  busy,
  onScan,
}: {
  readonly busy: boolean;
  readonly onScan: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2">
          <HardDrive className="size-4 shrink-0 text-primary" />
          <h3 className="font-sans text-sm font-semibold text-foreground">
            {t("storageCleanup.title")}
          </h3>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("storageCleanup.subtitle")}
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        data-testid="solir-storage-scan-btn"
        onClick={onScan}
        className="h-7 gap-1.5 px-2.5 text-xs"
      >
        {busy && <Loader2 className="size-3 animate-spin" />}
        {!busy && <RefreshCw className="size-3" />}
        <span>{resolveScanLabel(busy, t)}</span>
      </Button>
    </div>
  );
}

export function StorageCleanupCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const scan = useSlice((s) => s.storageCleanupScan);
  const busy = useSlice((s) => s.storageCleanupBusy);
  const lastResult = useSlice((s) => s.lastStorageCleanupResult);
  const [overrides, setOverrides] = useState<Readonly<Record<string, boolean>>>({});
  const [compactColdSessions, setCompactColdSessions] = useState(false);
  const [rebuildSearchIndex, setRebuildSearchIndex] = useState(false);

  const selected = collectSelectedCategories(scan?.categories ?? [], overrides);
  const hasWork = selected.ids.length > 0 || compactColdSessions || rebuildSearchIndex;
  const canClean = !busy && hasWork;

  const handleScan = () => {
    setOverrides({});
    void dispatch({ kind: "storage.cleanupScan" });
  };

  const handleToggleCategory = (cat: StorageCategory) => {
    const current = isCategorySelected(cat, overrides);
    setOverrides((prev) => ({ ...prev, [cat.id]: !current }));
  };

  const handleClean = () => {
    if (!canClean) return;
    void dispatch({
      kind: "storage.cleanupRun",
      categoryIds: selected.ids,
      compactColdSessions,
      rebuildSearchIndex,
    });
  };

  return (
    <div
      data-testid="solir-storage-cleanup-card"
      className="space-y-3.5 rounded-2xl border border-border bg-card p-4"
    >
      <StorageCleanupHeader busy={busy} onScan={handleScan} />

      {!scan && (
        <p className="py-1 text-xs text-muted-foreground">{t("storageCleanup.emptyHint")}</p>
      )}

      {scan && (
        <StorageScanBody
          scan={scan}
          overrides={overrides}
          selectedBytes={selected.bytes}
          compactColdSessions={compactColdSessions}
          rebuildSearchIndex={rebuildSearchIndex}
          busy={busy}
          canClean={canClean}
          onToggleCategory={handleToggleCategory}
          onCompactChange={setCompactColdSessions}
          onRebuildChange={setRebuildSearchIndex}
          onClean={handleClean}
        />
      )}

      {lastResult && <StorageCleanupResultBanner result={lastResult} />}
    </div>
  );
}
