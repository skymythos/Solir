import type { ToolRollupItem } from "../../lib/turnActivityClassify";
import { ReadingHistory } from "../../primitives/AutoScrollViewport";
import { useState, useContext } from "react";
import type { ConversationDetailMode } from "@solir/protocol";
import {
  ChevronDown,
  ChevronRight,
  FolderSearch,
  Loader2,
  Globe,
  Plug,
  Terminal,
} from "lucide-react";
import { useI18n, type TranslateFn } from "../../i18n";
import {
  formatShortDuration,
  type ActivityRenderItem,
  type ExplorationRollupItem,
  type TurnActivityGroupNode,
} from "../../lib/turnActivityModel";
import { StreamBlockRow } from "./StreamBlockRow";

function formatCountLabel(count: number, singular: string, plural: string): string {
  if (count === 1) return singular;
  return plural;
}

function formatExplorationSummary(
  readCount: number,
  searchCount: number,
  listCount: number,
  t: TranslateFn
): string {
  const parts: string[] = [];
  if (readCount > 0) {
    parts.push(
      formatCountLabel(
        readCount,
        t("stream.exploredFiles", { count: readCount }),
        t("stream.exploredFilesPlural", { count: readCount })
      )
    );
  }
  if (searchCount > 0) {
    parts.push(
      formatCountLabel(
        searchCount,
        t("stream.exploredSearches", { count: searchCount }),
        t("stream.exploredSearchesPlural", { count: searchCount })
      )
    );
  }
  if (listCount > 0) {
    parts.push(
      formatCountLabel(
        listCount,
        t("stream.exploredLists", { count: listCount }),
        t("stream.exploredListsPlural", { count: listCount })
      )
    );
  }
  return parts.join(", ");
}

function buildGroupHeadline(
  group: TurnActivityGroupNode,
  expanded: boolean,
  t: TranslateFn
): string {
  const duration = formatShortDuration(group.durationMs);
  const explore = formatExplorationSummary(group.readCount, group.searchCount, group.listCount, t);
  let primary = t("stream.working");
  if (!group.isActive && duration) {
    primary = t("stream.workedFor", { duration });
  }
  if (!group.isActive && !duration) {
    primary = formatCountLabel(
      group.totalSteps,
      t("stream.stepsCount", { count: group.totalSteps }),
      t("stream.stepsCountPlural", { count: group.totalSteps })
    );
  }
  if (!expanded && explore) {
    return `${primary} · ${t("stream.exploredSummary", { summary: explore })}`;
  }
  const tools = group.items.find((item) => item.kind === "tool_rollup");
  if (!expanded && tools?.kind === "tool_rollup")
    return [primary, rollupLabel(tools, t)].join(" · ");
  return primary;
}

function rollupLabel(item: ToolRollupItem | ExplorationRollupItem, t: TranslateFn) {
  const count = item.blocks.length;
  if (item.kind === "exploration_rollup") {
    const summary = formatExplorationSummary(item.readCount, item.searchCount, item.listCount, t);
    return t("stream.exploredSummary", { summary });
  }
  if (item.family === "web_search")
    return (
      (item.isStreaming && t("toolCard.webActive", { count })) ||
      t("toolCard.webActions", { count })
    );
  if (item.family === "command")
    return (
      (item.isStreaming && t("toolCard.commandsActive", { count })) ||
      t("toolCard.commands", { count })
    );
  const values = { count, name: item.name };
  return (item.isStreaming && t("toolCard.using", values)) || t("toolCard.used", values);
}
const rollupIcons = { mcp: Plug, web_search: Globe, command: Terminal };
function ToolRollupRow({
  item,
  detailMode,
}: {
  readonly item: ToolRollupItem | ExplorationRollupItem;
  readonly detailMode: ConversationDetailMode;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const label = rollupLabel(item, t);
  let Icon = FolderSearch;
  if (item.kind === "tool_rollup") Icon = rollupIcons[item.family];
  return (
    <div
      data-testid={`solir-exploration-rollup-${item.id}`}
      className="w-full min-w-0 max-w-full py-1"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          {item.isStreaming && <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />}
          {!item.isStreaming && <Icon className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate font-medium">{label}</span>
        </span>
        {open && <ChevronDown className="size-3.5 shrink-0" />}
        {!open && <ChevronRight className="size-3.5 shrink-0" />}
      </button>
      {open && (
        <ul className="mt-1.5 space-y-1 border-t border-border/45 pt-1.5">
          {item.blocks.map((blk) => (
            <li key={blk.id} className="min-w-0 text-xs">
              <StreamBlockRow blockId={blk.id} detailMode={detailMode} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function renderActivityItem(item: ActivityRenderItem, detailMode: ConversationDetailMode) {
  if (item.kind !== "block") {
    return <ToolRollupRow key={item.id} item={item} detailMode={detailMode} />;
  }
  return (
    <StreamBlockRow
      inActivity
      key={item.block.id}
      blockId={item.block.id}
      detailMode={detailMode}
    />
  );
}

function commandSummary(group: TurnActivityGroupNode, expanded: boolean, t: TranslateFn) {
  if (group.failedCount > 0)
    return (
      <span className="shrink-0 text-[var(--warn)]">
        {t("meter.failed", { count: group.failedCount })}
      </span>
    );
  if (!expanded && group.emptySearch)
    return <span className="shrink-0">{t("activity.noMatches")}</span>;
  return null;
}

export function TurnActivityDisclosure({
  group,
  detailMode,
}: {
  readonly group: TurnActivityGroupNode;
  readonly detailMode: ConversationDetailMode;
}) {
  const { t } = useI18n();
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const detached = useContext(ReadingHistory);
  const [automaticOpen, setAutomaticOpen] = useState(!group.autoFolded);
  if (automaticOpen === group.autoFolded && (!detached || !group.autoFolded))
    setAutomaticOpen(!group.autoFolded);
  const expanded = userExpanded ?? automaticOpen;
  const headline = buildGroupHeadline(group, expanded, t);

  return (
    <section
      data-testid={`solir-turn-activity-${group.id}`}
      data-auto-folded={String(group.autoFolded)}
      className="w-full min-w-0 max-w-full space-y-2"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setUserExpanded(!expanded)}
        className="group/disclosure inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-1 py-0.5 text-left text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        {group.isActive && <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />}
        <span className="truncate">{headline}</span>
        {commandSummary(group, expanded, t)}
        {expanded && <ChevronDown className="size-3.5 shrink-0 opacity-70" />}
        {!expanded && <ChevronRight className="size-3.5 shrink-0 opacity-70" />}
      </button>
      {expanded && (
        <div className="ml-2 space-y-2 border-l border-border pl-4">
          {group.items.map((item) => {
            let key: string;
            if (item.kind === "block") key = item.block.id;
            else key = item.id;
            return (
              <div
                key={key}
                className="relative before:absolute before:top-2.5 before:-left-[20.5px] before:size-2 before:rounded-full before:border before:border-muted-foreground/65 before:bg-background"
              >
                {renderActivityItem(item, detailMode)}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
