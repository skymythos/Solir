import { useState } from "react";
import type { ConversationDetailMode, StreamBlock } from "@solir/protocol";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Globe,
  Loader2,
  Plug,
  Terminal,
  XCircle,
} from "lucide-react";
import { useI18n, type TranslateFn } from "../i18n";
import { formatToolContent } from "../lib/formatToolContent";
import { formatShortDuration, isBlockFailed } from "../lib/turnActivityModel";
import { cn } from "../lib/utils";

function resolveToolIcon(toolKind: string | undefined, isRunning: boolean, isError: boolean) {
  if (isRunning) return <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />;
  if (isError) return <XCircle className="size-3.5 shrink-0 text-destructive" />;
  if (toolKind === "web_search") return <Globe className="size-3.5 shrink-0 text-primary/80" />;
  if (toolKind === "mcp") return <Plug className="size-3.5 shrink-0 text-primary/80" />;
  return <Terminal className="size-3.5 shrink-0 text-muted-foreground" />;
}

function resolveProseHeadline(
  block: StreamBlock,
  isRunning: boolean,
  isError: boolean,
  t: TranslateFn
): string {
  const kind = block.meta?.toolKind;
  if (kind === "web_search" || kind === "mcp") return block.title ?? t("stream.toolCall");
  if (isRunning) return t("stream.runningCommand");
  if (isError) return t("stream.commandFailed");
  return t("stream.ranCommand");
}

function resolveCommandHeadline(
  block: StreamBlock,
  detailMode: ConversationDetailMode,
  isError: boolean,
  t: TranslateFn
): string {
  if (detailMode === "STEPS_PROSE") {
    return resolveProseHeadline(block, Boolean(block.streaming), isError, t);
  }
  const cmd = block.meta?.command?.trim();
  if (cmd) return cmd;
  return block.title ?? t("stream.toolCall");
}

function resolveOutputText(block: StreamBlock): string {
  if (!block.content) return "";
  const fmt = formatToolContent(block.content);
  if (fmt.raw) return fmt.raw;
  if (fmt.output && fmt.args) return `${fmt.args}\n\n${fmt.output}`;
  return fmt.output ?? fmt.args ?? block.content;
}

function HoverCopyChip({ text, label }: { readonly text: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(text);
        setCopied(true);
      }}
      onMouseLeave={() => setCopied(false)}
      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity group-hover/tool:opacity-100 hover:bg-secondary hover:text-foreground"
    >
      {copied && <Check className="size-3 text-[var(--ok)]" />}
      {!copied && <Copy className="size-3" />}
    </button>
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

function TerminalExitFooter({
  block,
  isError,
  t,
}: {
  readonly block: StreamBlock;
  readonly isError: boolean;
  readonly t: TranslateFn;
}) {
  if (block.streaming) return null;
  const duration = formatShortDuration(block.meta?.durationMs ?? 0);
  if (!block.meta?.hasExitCode && !duration && !isError) return null;
  const badge = resolveExitBadge(block, isError, t);
  let statusClass = "text-[var(--ok)]";
  if (badge.isErr) statusClass = "text-destructive";

  return (
    <div className="flex items-center justify-between border-t border-border/55 bg-secondary/25 px-3 py-1 text-[11px] text-muted-foreground">
      <span className={cn("inline-flex items-center gap-1 font-medium", statusClass)}>
        <ExitBadgeIcon isErr={badge.isErr} />
        <span>{badge.label}</span>
      </span>
      {duration && <span className="font-mono text-[10.5px] tabular-nums">{duration}</span>}
    </div>
  );
}

function ToolChevron({
  canExpand,
  expanded,
}: {
  readonly canExpand: boolean;
  readonly expanded: boolean;
}) {
  if (!canExpand) return null;
  if (expanded) return <ChevronDown className="size-3.5" />;
  return <ChevronRight className="size-3.5" />;
}

interface TerminalHeaderActionsProps {
  readonly commandText: string;
  readonly output: string;
  readonly durationText: string;
  readonly expanded: boolean;
  readonly canExpand: boolean;
  readonly t: TranslateFn;
}

function TerminalHeaderActions(p: TerminalHeaderActionsProps) {
  return (
    <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
      {p.commandText && <HoverCopyChip text={p.commandText} label={p.t("stream.copyCommand")} />}
      {p.output && <HoverCopyChip text={p.output} label={p.t("stream.copyOutput")} />}
      {!p.expanded && p.durationText && (
        <span className="font-mono text-[10.5px] tabular-nums">{p.durationText}</span>
      )}
      <ToolChevron canExpand={p.canExpand} expanded={p.expanded} />
    </div>
  );
}

function TerminalDrawerBody(p: {
  readonly detailMode: ConversationDetailMode;
  readonly commandText: string;
  readonly output: string;
}) {
  return (
    <div className="border-t border-border/55 bg-secondary/25">
      {p.detailMode === "STEPS_PROSE" && p.commandText && (
        <div className="border-b border-border/45 px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
          $ {p.commandText}
        </div>
      )}
      {p.output && (
        <div className="solir-thin-scroll flex max-h-36 flex-col-reverse overflow-y-auto px-3 py-2">
          <pre className="m-0 w-full font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90">
            {p.output}
          </pre>
        </div>
      )}
    </div>
  );
}

function resolveContainerTone(isError: boolean): string {
  if (isError) return "border-destructive/35 bg-destructive/[0.04]";
  return "border-border/75 bg-card/85";
}

function resolveDefaultExpanded(
  detailMode: ConversationDetailMode,
  isRunning: boolean,
  isError: boolean,
  hasOutput: boolean
): boolean {
  if (!hasOutput) return false;
  if (isError) return true;
  return isRunning && detailMode === "STEPS_COMMANDS";
}

function buildTerminalViewModel(
  block: StreamBlock,
  detailMode: ConversationDetailMode,
  t: TranslateFn
) {
  const isRunning = Boolean(block.streaming);
  const isError = isBlockFailed(block);
  const output = resolveOutputText(block).trim();
  const commandText = block.meta?.command?.trim() ?? "";
  return {
    isRunning,
    isError,
    output,
    commandText,
    headline: resolveCommandHeadline(block, detailMode, isError, t),
    durationText: formatShortDuration(block.meta?.durationMs ?? 0),
    defaultExpanded: resolveDefaultExpanded(detailMode, isRunning, isError, Boolean(output)),
    canExpand: Boolean(output) || (detailMode === "STEPS_PROSE" && Boolean(commandText)),
  };
}

export function TerminalToolCard({
  block,
  detailMode,
}: {
  readonly block: StreamBlock;
  readonly detailMode: ConversationDetailMode;
}) {
  const { t } = useI18n();
  const vm = buildTerminalViewModel(block, detailMode, t);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? vm.defaultExpanded;

  return (
    <div
      data-testid={`solir-terminal-tool-${block.id}`}
      className={cn(
        "group/tool w-full min-w-0 max-w-full overflow-hidden rounded-xl border",
        resolveContainerTone(vm.isError)
      )}
    >
      <div className="flex w-full min-w-0 items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          disabled={!vm.canExpand}
          aria-expanded={vm.canExpand && expanded}
          onClick={() => {
            if (vm.canExpand) setUserExpanded(!expanded);
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-xs disabled:cursor-default"
        >
          {resolveToolIcon(block.meta?.toolKind, vm.isRunning, vm.isError)}
          <span
            className="truncate font-mono text-[12px] text-foreground/95"
            title={vm.commandText || vm.headline}
          >
            {vm.headline}
          </span>
        </button>
        <TerminalHeaderActions
          commandText={vm.commandText}
          output={vm.output}
          durationText={vm.durationText}
          expanded={expanded}
          canExpand={vm.canExpand}
          t={t}
        />
      </div>
      {expanded && (
        <TerminalDrawerBody
          detailMode={detailMode}
          commandText={vm.commandText}
          output={vm.output}
        />
      )}
      {expanded && <TerminalExitFooter block={block} isError={vm.isError} t={t} />}
    </div>
  );
}
