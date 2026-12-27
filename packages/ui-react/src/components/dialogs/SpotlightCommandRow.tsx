import { searchLimits } from "../../lib/searchLimits";
import type { ComponentType, KeyboardEvent } from "react";
import {
  AppWindow,
  Code2,
  Database,
  FileCode2,
  FolderGit2,
  Loader2,
  MessageSquare,
  Search,
  Send,
  Settings,
  Sparkles,
  UserRound,
  Workflow,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";
import type { SpotlightGroup, SpotlightIconKind, SpotlightItem } from "./SpotlightCommandSources";

type IconComponent = ComponentType<{ className?: string }>;

const ITEM_ICON: Readonly<Record<SpotlightIconKind, IconComponent>> = {
  vault: Database,
  project: FolderGit2,
  session: MessageSquare,
  file: FileCode2,
  tab: AppWindow,
  ide: Code2,
  settings: Settings,
  profile: UserRound,
  automation: Workflow,
  action: Sparkles,
  ask: Send,
};

function rowClass(active: boolean): string {
  if (active) {
    return "bg-primary/12 text-foreground";
  }
  return "text-foreground/85 hover:bg-secondary/75";
}

function SpotlightCommandRow(props: {
  readonly item: SpotlightItem;
  readonly active: boolean;
  readonly onHover: () => void;
  readonly onSelect: () => void;
}) {
  const { item, active } = props;
  const Icon = ITEM_ICON[item.icon];
  return (
    <button
      type="button"
      aria-pressed={active}
      data-testid={`solir-spotlight-item-${item.id}`}
      data-active={String(active)}
      onMouseEnter={props.onHover}
      onClick={props.onSelect}
      className={cn(
        "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
        rowClass(active)
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <Icon className="size-3.5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-foreground">{item.title}</div>
          {item.subtitle && (
            <div className="truncate text-[11px] text-muted-foreground">{item.subtitle}</div>
          )}
        </div>
      </div>
      {item.badge && (
        <span className="shrink-0 rounded-md bg-foreground/[0.07] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          {item.badge}
        </span>
      )}
    </button>
  );
}

export function SpotlightCommandGroupList(props: {
  readonly groups: readonly SpotlightGroup[];
  readonly activeItemId: string | null;
  readonly itemIndexById: ReadonlyMap<string, number>;
  readonly onHoverIndex: (idx: number) => void;
  readonly onSelectItem: (item: SpotlightItem) => void;
}) {
  const { t } = useI18n();
  if (props.groups.length === 0) {
    return (
      <div className="px-3 py-8 text-center text-xs text-muted-foreground">
        {t("spotlight.emptyResults")}
      </div>
    );
  }
  return (
    <div data-testid="solir-spotlight-listbox" className="space-y-2.5 p-1">
      {props.groups.map((group) => (
        <div
          key={group.id}
          data-testid={`solir-spotlight-group-${group.id}`}
          className="space-y-0.5"
        >
          <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
            {t(group.labelKey)}
          </div>
          {group.items.map((item) => {
            const idx = props.itemIndexById.get(item.id) ?? 0;
            return (
              <SpotlightCommandRow
                key={item.id}
                item={item}
                active={props.activeItemId === item.id}
                onHover={() => props.onHoverIndex(idx)}
                onSelect={() => props.onSelectItem(item)}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function SpotlightSearchBar(props: {
  readonly query: string;
  readonly trimmedQuery: string;
  readonly sessionSearchBusy: boolean;
  readonly ariaLabel: string;
  readonly onChange: (next: string) => void;
  readonly onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
  readonly onVaultSearch: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="solir-spotlight-input"
            aria-label={props.ariaLabel}
            value={props.query}
            onChange={(e) => props.onChange(e.target.value)}
            onKeyDown={props.onKeyDown}
            placeholder={t("spotlight.palettePlaceholder")}
            className="pl-8"
          />
        </div>
        {props.trimmedQuery.length >= searchLimits.minimumChars && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="solir-spotlight-vault-search-btn"
            onClick={props.onVaultSearch}
            className="h-8 shrink-0 gap-1.5 text-xs"
          >
            {props.sessionSearchBusy && <Loader2 className="size-3 animate-spin" />}
            {!props.sessionSearchBusy && <Database className="size-3" />}
            <span>{t("spotlight.searchVaultAction")}</span>
          </Button>
        )}
      </div>
      {props.sessionSearchBusy && (
        <div className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          <span>{t("spotlight.searchingVault")}</span>
        </div>
      )}
    </div>
  );
}
