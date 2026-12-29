import { useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Globe,
  Loader2,
  Plug,
  XCircle,
} from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import { webActivity, type WebActivity, type WebSource } from "@solir/stave";
import { useDispatch } from "../primitives/StaveContext";
import { useI18n, type TranslateFn } from "../i18n";
import { formatShortDuration, isBlockFailed } from "../lib/turnActivityModel";
import { cn } from "../lib/utils";
import { ToolResult } from "./ToolResult";

const collapsedSourceCount = 3;

function SourceItem({ source }: { readonly source: WebSource }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  return (
    <li>
      <button
        type="button"
        title={source.url}
        aria-label={t("toolCard.openSource", { site: source.host })}
        className="group/source flex w-full min-w-0 flex-col rounded-lg px-2 py-1.5 text-left hover:bg-muted/60"
        onClick={() => void dispatch({ kind: "browser.openTab", mode: "user", url: source.url })}
      >
        <span className="flex w-full items-center gap-2">
          <span className="truncate font-medium">{source.title}</span>
          <span
            dir="ltr"
            className="ml-auto max-w-[45%] truncate text-[11px] text-muted-foreground"
          >
            {source.host}
          </span>
          <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground group-hover/source:text-foreground" />
        </span>
        {source.snippet && (
          <span className="mt-0.5 line-clamp-2 [overflow-wrap:anywhere] text-[11.5px] leading-relaxed text-muted-foreground">
            {source.snippet}
          </span>
        )}
      </button>
    </li>
  );
}
function WebResults({ data }: { readonly data: WebActivity }) {
  const { t } = useI18n();
  const [more, setMore] = useState(false);
  let sources: readonly WebSource[] = data.sources.slice(0, collapsedSourceCount);
  if (more) sources = data.sources;
  return (
    <div className="solir-thin-scroll max-h-80 overflow-y-auto border-t border-border/55 p-1.5">
      {data.queries.length > 1 && (
        <ul className="flex flex-wrap gap-1 px-2 py-1">
          {data.queries.map((q) => (
            <li
              key={q}
              className="max-w-full truncate rounded-md bg-muted px-2 py-0.5 text-[11px]"
              title={q}
            >
              {q}
            </li>
          ))}
        </ul>
      )}
      <ul>
        {sources.map((s) => (
          <SourceItem key={s.url} source={s} />
        ))}
      </ul>
      {data.sources.length > collapsedSourceCount && (
        <button
          type="button"
          aria-expanded={more}
          onClick={() => setMore(!more)}
          className="px-2 py-1 text-muted-foreground hover:text-foreground"
        >
          {(more && t("toolCard.lessSources")) ||
            t("toolCard.moreSources", { count: data.sources.length - 3 })}
        </button>
      )}
      {data.truncated && <p className="px-2 text-muted-foreground">{t("toolCard.resultCut")}</p>}
    </div>
  );
}
function activityLabel(action: WebActivity["action"], active: boolean, t: TranslateFn) {
  if (action === "openPage") return (active && t("toolCard.opening")) || t("toolCard.openPage");
  if (action === "findInPage") return (active && t("toolCard.finding")) || t("toolCard.findInPage");
  return (active && t("toolCard.searching")) || t("toolCard.search");
}
function canExpand(block: StreamBlock, web: WebActivity | null) {
  if (web) return web.queries.length > 1 || web.sources.length > 0 || web.truncated;
  return !!block.content;
}
function ActivityIcon({
  block,
  failed,
}: {
  readonly block: StreamBlock;
  readonly failed: boolean;
}) {
  const cls = "size-3.5 shrink-0 text-muted-foreground";
  if (block.streaming) return <Loader2 className={cn(cls, "animate-spin")} />;
  if (failed) return <XCircle className={cn(cls, "text-destructive")} />;
  if (block.meta?.toolKind === "web_search") return <Globe className={cls} />;
  return <Plug className={cls} />;
}
function HeaderText({
  block,
  web,
  failed,
  open,
}: {
  readonly block: StreamBlock;
  readonly web: WebActivity | null;
  readonly failed: boolean;
  readonly open: boolean;
}) {
  const { t } = useI18n();
  const label = block.title || block.meta?.command || t("stream.toolCall");
  return (
    <>
      {web && (
        <span className="shrink-0 text-muted-foreground">
          {activityLabel(web.action, !!block.streaming, t)}
        </span>
      )}
      <span
        className={cn(
          "min-w-0 font-medium",
          !open && "truncate",
          open && "whitespace-pre-wrap [overflow-wrap:anywhere]"
        )}
      >
        {label}
      </span>
      <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">
        {formatShortDuration(block.meta?.durationMs ?? 0)}
      </span>
      {failed && <span className="shrink-0 text-destructive">{t("stream.toolFailed")}</span>}
    </>
  );
}
function ExpandedCard({
  web,
  block,
}: {
  readonly block: StreamBlock;
  readonly web: WebActivity | null;
}) {
  if (web) return <WebResults data={web} />;
  return <ToolResult content={block.content} />;
}
export function ToolActivityCard({ block }: { readonly block: StreamBlock }) {
  const [expanded, expand] = useState<boolean | null>(null);
  const web = webActivity(block);
  const failed = isBlockFailed(block);
  const available = canExpand(block, web);
  const open = available && (expanded ?? failed);
  return (
    <section
      className={cn(
        "min-w-0 overflow-hidden rounded-xl border border-border/70 bg-card text-xs",
        failed && "border-destructive/35"
      )}
    >
      <button
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left enabled:hover:bg-secondary/40"
        type="button"
        disabled={!available}
        aria-expanded={open}
        onClick={() => expand(!open)}
      >
        <ActivityIcon block={block} failed={failed} />
        <HeaderText block={block} web={web} failed={failed} open={open} />
        {open && <ChevronDown className="size-3.5 shrink-0" />}
        {!open && available && <ChevronRight className="size-3.5 shrink-0" />}
      </button>
      {open && <ExpandedCard block={block} web={web} />}
    </section>
  );
}
