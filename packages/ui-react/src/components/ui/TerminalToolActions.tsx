import { supportsAgentFeature } from "@solir/stave";
import type { ConversationDetailMode, StreamBlock } from "@solir/protocol";
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardList,
  XCircle,
} from "lucide-react";
import { useStaveGraph, useSlice } from "../../primitives/StaveContext";
import { useI18n, type TranslateFn } from "../../i18n";
import { formatShortDuration } from "../../lib/turnActivityModel";
import { cn } from "../../lib/utils";
import { TooltipIconButton } from "./tooltip";
import { CopyButton } from "./CopyButton";

const overflowSlackPx = 2;

function InspectProcess({ block }: { readonly block: StreamBlock }) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const local = useSlice(
    (s) => s.activeSessionId === block.sessionId && supportsAgentFeature(s, "backgroundProcesses")
  );
  if (!local) return null;
  const open = async () => {
    const viewKey = graph.getState().sessionViewKey;
    await graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "processes" });
    const state = graph.getState();
    if (state.sessionViewKey !== viewKey || state.workbenchTab !== "processes") return;
    await graph.dispatcher.dispatch({
      kind: "tool.adjust",
      viewKey,
      tabId: state.activeWorkspaceTabId,
      options: { focus: block.id },
    });
  };
  return (
    <TooltipIconButton label={t("activity.processes")} onClick={() => void open()}>
      <Activity />
    </TooltipIconButton>
  );
}

function ToolChevron({
  canExpand,
  expanded,
  onToggle,
  t,
}: {
  readonly canExpand: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly t: TranslateFn;
}) {
  if (!canExpand) return null;
  let label = t("stream.expandDetails");
  if (expanded) label = t("stream.collapseDetails");
  return (
    <TooltipIconButton label={label} aria-expanded={expanded} onClick={onToggle}>
      {expanded && <ChevronDown />}
      {!expanded && <ChevronRight />}
    </TooltipIconButton>
  );
}

interface TerminalHeaderActionsProps {
  readonly block: StreamBlock;
  readonly commandText: string;
  readonly output: string;
  readonly durationText: string;
  readonly expanded: boolean;
  readonly canExpand: boolean;
  readonly onToggleExpand: () => void;
  readonly t: TranslateFn;
}

export function TerminalHeaderActions(p: TerminalHeaderActionsProps) {
  return (
    <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
      <div className="flex gap-0.5 transition-opacity group-hover/tool:opacity-100 focus-within:opacity-100 [@media(hover:hover)]:opacity-0">
        {p.commandText && p.block.id.startsWith("blk-tool-") && <InspectProcess block={p.block} />}
        {p.commandText && (
          <CopyButton
            content={p.commandText}
            icon={ClipboardCopy}
            label={p.t("stream.copyCommand")}
          />
        )}
        {p.output && (
          <CopyButton content={p.output} icon={ClipboardList} label={p.t("stream.copyOutput")} />
        )}
      </div>
      {!p.expanded && p.durationText && (
        <span className="px-0.5 font-mono text-[10.5px] tabular-nums">{p.durationText}</span>
      )}
      <ToolChevron
        canExpand={p.canExpand}
        expanded={p.expanded}
        onToggle={p.onToggleExpand}
        t={p.t}
      />
    </div>
  );
}

function resolveOutputScrollClass(
  isRunning: boolean,
  isError: boolean,
  fullOutput: boolean
): string {
  if (fullOutput) return "px-3 py-2";
  if (isRunning)
    return "solir-thin-scroll flex max-h-44 flex-col-reverse overflow-y-auto px-3 py-2";
  if (isError) return "solir-thin-scroll max-h-64 overflow-y-auto px-3 py-2";
  return "solir-thin-scroll max-h-44 overflow-y-auto px-3 py-2";
}

export function TerminalDrawerBody(p: {
  readonly detailMode: ConversationDetailMode;
  readonly commandText: string;
  readonly output: string;
  readonly isRunning: boolean;
  readonly isError: boolean;
  readonly fullOutput: boolean;
  readonly onOverflowChange: (overflow: boolean) => void;
}) {
  const showProseCommand = p.detailMode === "STEPS_PROSE" && Boolean(p.commandText);
  if (!showProseCommand && !p.output) return null;
  const measureOutput = (el: HTMLDivElement | null) => {
    if (!el || p.fullOutput) return;
    const sync = () => {
      p.onOverflowChange(el.scrollHeight > el.clientHeight + overflowSlackPx);
    };
    sync();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  };
  return (
    <div className="border-t border-border/55 bg-secondary/25">
      {showProseCommand && (
        <div className="select-text border-b border-border/45 px-3 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">
          $ {p.commandText}
        </div>
      )}
      {p.output && (
        <div
          ref={measureOutput}
          className={resolveOutputScrollClass(p.isRunning, p.isError, p.fullOutput)}
        >
          <pre className="m-0 w-full select-text font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90">
            {p.output}
          </pre>
        </div>
      )}
    </div>
  );
}

function resolveExitBadge(block: StreamBlock, isError: boolean, t: TranslateFn) {
  if (block.meta?.hasExitCode) {
    const code = block.meta.exitCode ?? 0;
    if (code !== 0) return { isErr: true, label: t("stream.exitCode", { code }) };
    return { isErr: false, label: t("stream.exitSuccess") };
  }
  if (isError) return { isErr: true, label: t("stream.toolFailed") };
  return { isErr: false, label: t("stream.exitSuccess") };
}

function ExitBadgeIcon({ isErr }: { readonly isErr: boolean }) {
  if (isErr) return <XCircle className="size-3" />;
  return <Check className="size-3" />;
}

function FullOutputToggle({
  fullOutput,
  onToggleFull,
  t,
}: {
  readonly fullOutput: boolean;
  readonly onToggleFull: () => void;
  readonly t: TranslateFn;
}) {
  let label = t("stream.showFullOutput");
  if (fullOutput) label = t("stream.collapseOutput");
  return (
    <button
      type="button"
      aria-expanded={fullOutput}
      onClick={onToggleFull}
      className="cursor-pointer font-medium text-foreground/80 underline-offset-2 transition-colors hover:text-foreground hover:underline"
    >
      {label}
    </button>
  );
}

function shouldRenderExitFooter(
  block: StreamBlock,
  duration: string,
  isError: boolean,
  canToggleFull: boolean
): boolean {
  if (block.streaming) return false;
  return Boolean(block.meta?.hasExitCode) || Boolean(duration) || isError || canToggleFull;
}

export function TerminalExitFooter(p: {
  readonly block: StreamBlock;
  readonly isError: boolean;
  readonly emptySearch: boolean;
  readonly canToggleFull: boolean;
  readonly fullOutput: boolean;
  readonly onToggleFull: () => void;
  readonly t: TranslateFn;
}) {
  const duration = formatShortDuration(p.block.meta?.durationMs ?? 0);
  if (!shouldRenderExitFooter(p.block, duration, p.isError, p.canToggleFull)) return null;
  const badge = resolveExitBadge(p.block, p.isError, p.t);
  let statusClass = "text-[var(--ok)]";
  if (badge.isErr) statusClass = "text-destructive";
  if (p.emptySearch) statusClass = "text-muted-foreground";

  return (
    <div className="flex items-center justify-between gap-2 border-t border-border/55 bg-secondary/25 px-3 py-1 text-[11px] text-muted-foreground">
      <span className={cn("inline-flex items-center gap-1 font-medium", statusClass)}>
        {p.emptySearch && <span>{p.t("activity.noMatches")} ·</span>}
        {!p.emptySearch && <ExitBadgeIcon isErr={badge.isErr} />}
        <span>{badge.label}</span>
      </span>
      <div className="flex items-center gap-2.5">
        {p.canToggleFull && (
          <FullOutputToggle fullOutput={p.fullOutput} onToggleFull={p.onToggleFull} t={p.t} />
        )}
        {duration && <span className="font-mono text-[10.5px] tabular-nums">{duration}</span>}
      </div>
    </div>
  );
}
