import { turnPhase } from "@solir/protocol";
import { useState } from "react";
import {
  activeWorkspaceDir,
  type ConversationResource,
  type ResourceGroup,
  type ResourceKind,
} from "@solir/stave";
import {
  ArrowUpRight,
  BookOpen,
  File,
  FileText,
  GitPullRequest,
  Globe,
  Image,
  MessageSquareText,
  Search,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { parseMarkdownLinkTarget } from "../../lib/markdownInline";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { openFileTargetInWorkbench } from "../MarkdownInlineLink";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { useConversationResources, useTurnSources } from "./useConversationResources";

const icons: Record<ResourceKind, LucideIcon> = {
  url: Globe,
  file: File,
  image: Image,
  search: Search,
  document: FileText,
  tool: SquareTerminal,
  site: Globe,
  "pull-request": GitPullRequest,
};
type RowProps = {
  readonly row: ConversationResource;
  readonly compact?: boolean;
  readonly close?: () => void;
};
const rowClass =
  "group flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] transition-colors hover:bg-secondary/70 focus-visible:bg-secondary";
function useJump({ row, close }: RowProps) {
  const dispatch = useDispatch();
  const split = useSlice(
    (s) => s.workspaceLayoutMode === "full" || s.capabilities.viewportClass !== "wide"
  );
  return () => {
    close?.();
    if (split) void dispatch({ kind: "workspace.setLayoutMode", mode: "chat" });
    void dispatch({
      kind: "conversation.find",
      action: "jump",
      blockId: row.blockId,
      eventSeq: row.eventSeq,
    });
  };
}

function ResourceRow(props: RowProps) {
  const { row, compact, close } = props;
  const { t } = useI18n();
  const graph = useStaveGraph();
  const dir = useSlice(activeWorkspaceDir);
  const jump = useJump(props);
  const Icon = icons[row.kind];
  const body = (
    <>
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium">{row.title}</span>
        {!compact && row.value !== row.title && (
          <span dir="auto" className="truncate text-xs text-muted-foreground">
            {row.value}
          </span>
        )}
      </span>
    </>
  );
  if (row.kind === "search" || row.kind === "tool")
    return (
      <button type="button" className={rowClass} title={row.value} onClick={jump}>
        {body}
      </button>
    );
  const target = parseMarkdownLinkTarget(row.value);
  if (target?.kind === "external")
    return (
      <a
        className={rowClass}
        href={target.url}
        target="_blank"
        rel="noreferrer"
        onClick={close}
        title={target.url}
      >
        {body}
        <ArrowUpRight className="size-3 shrink-0 text-muted-foreground" />
      </a>
    );
  const open = () => {
    if (target?.kind !== "file" && target?.kind !== "relative") return jump();
    if (target.kind === "file" && !target.path.startsWith(dir + "/") && !row.sourceSessionId)
      return jump();
    close?.();
    openFileTargetInWorkbench(graph, target, t, {
      turnId: row.turnId,
      sourceSessionId: row.sourceSessionId,
    });
  };
  return (
    <button className={rowClass} type="button" onClick={open} title={row.value}>
      {body}
    </button>
  );
}

function ResourceItem(props: RowProps) {
  const { t } = useI18n();
  const jump = useJump(props);
  return (
    <div className="group/entry flex min-w-0 items-center gap-0.5">
      <div className="min-w-0 flex-1">
        <ResourceRow {...props} />
      </div>
      {!props.compact && (
        <button
          type="button"
          aria-label={t("activity.jump")}
          title={t("activity.jump")}
          onClick={jump}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-secondary focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 group-hover/entry:opacity-100"
        >
          <MessageSquareText className="size-3.5" />
        </button>
      )}
    </div>
  );
}

export function ResourceList({
  rows,
  compact,
  close,
}: {
  readonly rows: readonly ConversationResource[];
  readonly compact?: boolean;
  readonly close?: () => void;
}) {
  return (
    <div className="space-y-0.5">
      {rows.map((row) => (
        <ResourceItem key={row.kind + "\n" + row.value} row={row} close={close} compact={compact} />
      ))}
    </div>
  );
}

function emptyMessage(group: ResourceGroup, filter: string) {
  if (filter) return "activity.noMatches";
  if (group === "sources") return "activity.noneSources";
  return "activity.noneOutputs";
}
function earlierLabel(status: ReturnType<typeof useConversationResources>["status"]) {
  if (status === "loading") return "activity.loading";
  if (status === "failed") return "activity.retry";
  return "activity.earlier";
}

export function ResourceTab({ group }: { readonly group: ResourceGroup }) {
  const resources = useConversationResources();
  const { t } = useI18n();
  const [filter, setFilter] = useState("");
  const dispatch = useDispatch();
  const needle = filter.trim().toLowerCase();
  const rows = resources[group].filter((row) =>
    (row.title + "\n" + row.value).toLowerCase().includes(needle)
  );
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2 px-1" data-testid={"solir-" + group}>
      <div className="flex items-center gap-2 px-2 pt-1 text-sm font-medium">
        <h2>{t(groupLabel[group])}</h2>
        <span className="text-xs text-muted-foreground tabular-nums">
          {resources[group].length}
        </span>
      </div>
      <label className="mx-1 flex items-center gap-2 rounded-lg bg-secondary/60 px-2.5 py-1.5 text-sm text-muted-foreground focus-within:ring-1 focus-within:ring-ring">
        <Search className="size-3.5" />
        <input
          type="search"
          value={filter}
          placeholder={t("activity.find")}
          aria-label={t("activity.find")}
          onChange={(e) => setFilter(e.target.value)}
          className="min-w-0 flex-1 bg-transparent text-foreground outline-none"
        />
      </label>
      <div className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto pb-4">
        <ResourceList rows={rows} />
        {!rows.length && (
          <p className="mx-auto max-w-xs px-3 py-12 text-center text-sm text-muted-foreground">
            {t(emptyMessage(group, needle))}
          </p>
        )}
        {resources.earlier && (
          <button
            type="button"
            disabled={resources.status === "loading"}
            onClick={() => void dispatch({ kind: "conversation.resources" })}
            className="mx-auto block cursor-pointer rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-secondary"
          >
            {t(earlierLabel(resources.status))}
          </button>
        )}
      </div>
    </section>
  );
}

export const groupLabel = { sources: "activity.sources", outputs: "activity.outputs" } as const;

export function AnswerSources({
  sessionId,
  turnId,
}: {
  readonly sessionId: string;
  readonly turnId: string;
}) {
  const sources = useTurnSources(sessionId, turnId);
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!sources.length) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="mt-1 inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/70 px-2.5 py-1 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <BookOpen className="size-3.5" />
          {t("activity.sources")} · {sources.length}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="solir-thin-scroll max-h-[min(24rem,60vh)] w-80 overflow-y-auto p-2"
      >
        <ResourceList rows={sources} close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

export function answerTurn(block: import("@solir/protocol").StreamBlock) {
  if (
    block.role !== "assistant" ||
    block.kind !== "text" ||
    block.streaming ||
    block.meta?.phase === turnPhase.commentary
  )
    return;
  return block.meta?.turnId;
}
