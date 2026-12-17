import { Lock } from "lucide-react";
import type { ConnectorMaterialItemSummary, ConnectorMaterialKind } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";

export type MaterialCategoryFilter = "all" | ConnectorMaterialKind;

const FILTER_TABS: readonly {
  readonly id: MaterialCategoryFilter;
  readonly labelKey: MessageKey;
}[] = [
  { id: "all", labelKey: "connector.materialsFilterAll" },
  { id: "instructions", labelKey: "connector.materialsFilterInstructions" },
  { id: "skill", labelKey: "connector.materialsFilterSkills" },
  { id: "mcp", labelKey: "connector.materialsFilterMcp" },
  { id: "session", labelKey: "connector.materialsFilterSessions" },
];

const KIND_BADGE_KEY: Readonly<Record<ConnectorMaterialKind, MessageKey>> = {
  instructions: "connector.materialsFilterInstructions",
  skill: "connector.materialsFilterSkills",
  mcp: "connector.materialsFilterMcp",
  session: "connector.materialsFilterSessions",
};

export function isMaterialSelected(
  item: ConnectorMaterialItemSummary,
  overrides: Readonly<Record<string, boolean>>
): boolean {
  if (Object.prototype.hasOwnProperty.call(overrides, item.id)) {
    return overrides[item.id] === true;
  }
  return item.selectedByDefault;
}

function countByCategory(
  items: readonly ConnectorMaterialItemSummary[],
  category: MaterialCategoryFilter
): number {
  if (category === "all") return items.length;
  let total = 0;
  for (const item of items) {
    if (item.kind === category) total += 1;
  }
  return total;
}

function resolveTabButtonClass(active: boolean): string {
  if (active) {
    return "rounded-lg bg-foreground px-2.5 py-1 text-xs font-medium text-background";
  }
  return "rounded-lg border border-border/70 bg-secondary/50 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground";
}

export function ConnectorMaterialsList({
  items,
  activeFilter,
  overrides,
  onSelectFilter,
  onToggleItem,
}: {
  items: readonly ConnectorMaterialItemSummary[];
  activeFilter: MaterialCategoryFilter;
  overrides: Readonly<Record<string, boolean>>;
  onSelectFilter: (next: MaterialCategoryFilter) => void;
  onToggleItem: (item: ConnectorMaterialItemSummary) => void;
}) {
  const { t } = useI18n();
  const visibleItems = items.filter((item) => activeFilter === "all" || item.kind === activeFilter);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTER_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={resolveTabButtonClass(activeFilter === tab.id)}
            onClick={() => onSelectFilter(tab.id)}
          >
            {t(tab.labelKey)} ({countByCategory(items, tab.id)})
          </button>
        ))}
      </div>

      {visibleItems.length === 0 && (
        <div className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
          {t("connector.materialsEmptyCategory")}
        </div>
      )}

      {visibleItems.length > 0 && (
        <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {visibleItems.map((item) => {
            const checked = isMaterialSelected(item, overrides);
            return (
              <label
                key={item.id}
                className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/80 bg-secondary/30 px-3 py-2.5 hover:bg-secondary/50"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  aria-label={item.name}
                  className="mt-0.5 size-4 rounded border-border accent-primary"
                  onChange={() => onToggleItem(item)}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {item.name}
                    </span>
                    <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {t(KIND_BADGE_KEY[item.kind])}
                    </span>
                    <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {item.source} · {item.scope}
                    </span>
                    {item.projectName && (
                      <span className="truncate text-[10px] text-muted-foreground">
                        {item.projectName}
                      </span>
                    )}
                  </div>

                  {item.preview && (
                    <div className="line-clamp-2 font-mono text-[11px] text-muted-foreground">
                      {item.preview}
                    </div>
                  )}

                  {item.scrubbedKeys.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                        <Lock className="size-2.5" />
                        {t("connector.materialsScrubbedKeysLabel")}: {item.scrubbedKeys.join(", ")}
                      </span>
                    </div>
                  )}
                </div>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
