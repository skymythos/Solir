import { byteScale } from "../../lib/units";
import { CheckCircle2 } from "lucide-react";
import type { StaveState } from "@solir/stave";
import { useI18n } from "../../i18n";
import { Badge } from "../ui/badge";
import { Switch } from "../ui/primitives";

export type StorageScan = NonNullable<StaveState["storageCleanupScan"]>;
export type StorageCategory = StorageScan["categories"][number];
type StorageCleanupResult = NonNullable<StaveState["lastStorageCleanupResult"]>;

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < byteScale.kib) return `${Math.round(bytes)} B`;
  if (bytes < byteScale.mib) return `${(bytes / byteScale.kib).toFixed(1)} KB`;
  if (bytes < byteScale.gib) return `${(bytes / byteScale.mib).toFixed(1)} MB`;
  return `${(bytes / byteScale.gib).toFixed(2)} GB`;
}

export function isCategorySelected(
  category: StorageCategory,
  overrides: Readonly<Record<string, boolean>>
): boolean {
  const override = overrides[category.id];
  if (override !== undefined) return override;
  return category.safeDefault;
}

export function collectSelectedCategories(
  categories: readonly StorageCategory[],
  overrides: Readonly<Record<string, boolean>>
): { readonly ids: readonly string[]; readonly bytes: number } {
  const ids: string[] = [];
  let bytes = 0;
  for (const cat of categories) {
    if (!isCategorySelected(cat, overrides)) continue;
    ids.push(cat.id);
    bytes += cat.bytes;
  }
  return { ids, bytes };
}

function categoryRowClass(selected: boolean): string {
  if (selected) {
    return "flex items-center justify-between gap-3 rounded-xl border border-primary/45 bg-primary/5 px-3 py-2.5";
  }
  return "flex items-center justify-between gap-3 rounded-xl border border-border/75 bg-background/55 px-3 py-2.5";
}

export function StorageCategoryRow(props: {
  readonly category: StorageCategory;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
}) {
  const { t } = useI18n();
  return (
    <label
      data-testid={`solir-storage-category-${props.category.id}`}
      className={categoryRowClass(props.selected)}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <input
          type="checkbox"
          checked={props.selected}
          disabled={props.disabled}
          aria-label={props.category.label}
          onChange={props.onToggle}
          className="size-3.5 shrink-0 cursor-pointer rounded border-border accent-primary"
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-xs font-medium text-foreground">
              {props.category.label}
            </span>
            {props.category.safeDefault && (
              <Badge variant="default" className="text-[10px]">
                {t("storageCleanup.safeDefaultBadge")}
              </Badge>
            )}
          </div>
          <div className="text-[11px] text-muted-foreground">
            {t("storageCleanup.itemsCount", { count: props.category.itemCount })}
          </div>
        </div>
      </div>
      <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-foreground">
        {formatStorageBytes(props.category.bytes)}
      </span>
    </label>
  );
}

export function StorageCleanupResultBanner({ result }: { readonly result: StorageCleanupResult }) {
  const { t } = useI18n();
  return (
    <div
      data-testid="solir-storage-cleanup-result"
      className="space-y-1 rounded-xl border border-[var(--ok)]/35 bg-[var(--ok)]/10 px-3.5 py-2.5 text-xs text-foreground"
    >
      <div className="flex items-center gap-1.5 font-medium text-[var(--ok)]">
        <CheckCircle2 className="size-3.5 shrink-0" />
        <span>
          {t("storageCleanup.resultSummary", {
            bytes: formatStorageBytes(result.bytesFreed),
            items: result.itemsRemoved,
          })}
        </span>
      </div>
      {result.sessionsArchived > 0 && (
        <div className="text-[11px] text-muted-foreground">
          {t("storageCleanup.resultCompacted", { count: result.sessionsArchived })}
        </div>
      )}
      {result.indexRebuilt && (
        <div className="text-[11px] text-muted-foreground">
          {t("storageCleanup.resultIndexRebuilt")}
        </div>
      )}
      {result.warnings.length > 0 && (
        <ul className="list-disc pl-4 text-[11px] text-destructive">
          {result.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StorageMaintenanceOptions(props: {
  readonly compactColdSessions: boolean;
  readonly rebuildSearchIndex: boolean;
  readonly disabled: boolean;
  readonly onCompactChange: (next: boolean) => void;
  readonly onRebuildChange: (next: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/70 bg-background/45">
      <div className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
        <span className="text-foreground">{t("storageCleanup.compactColdSessions")}</span>
        <Switch
          data-testid="solir-storage-compact-switch"
          aria-label={t("storageCleanup.compactColdSessions")}
          checked={props.compactColdSessions}
          disabled={props.disabled}
          onCheckedChange={props.onCompactChange}
        />
      </div>
      <div className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
        <span className="text-foreground">{t("storageCleanup.rebuildSearchIndex")}</span>
        <Switch
          data-testid="solir-storage-rebuild-switch"
          aria-label={t("storageCleanup.rebuildSearchIndex")}
          checked={props.rebuildSearchIndex}
          disabled={props.disabled}
          onCheckedChange={props.onRebuildChange}
        />
      </div>
    </div>
  );
}
