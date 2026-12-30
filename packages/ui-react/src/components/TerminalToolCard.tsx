import { useState } from "react";
import {
  TerminalDrawerBody,
  TerminalExitFooter,
  TerminalHeaderActions,
} from "./ui/TerminalToolActions";
import type { ConversationDetailMode, StreamBlock } from "@solir/protocol";
import { Globe, Loader2, Plug, Terminal, XCircle } from "lucide-react";
import { useI18n, type TranslateFn } from "../i18n";
import { formatToolContent } from "../lib/formatToolContent";
import { formatShortDuration, isBlockFailed } from "../lib/turnActivityModel";
import { cn } from "../lib/utils";

const previewOutputLines = 8;
const previewOutputChars = 480;

function isLongOutputText(output: string): boolean {
  if (output.length > previewOutputChars) return true;
  return output.split("\n").length > previewOutputLines;
}

function hasActiveTextSelection(): boolean {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") return false;
  const text = window.getSelection()?.toString() ?? "";
  return text.length > 0;
}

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

function resolveContainerTone(isError: boolean): string {
  if (isError) return "border-destructive/35 bg-destructive/[0.04]";
  return "border-border/75 bg-card/85";
}

function resolveAlignmentClass(expanded: boolean): string {
  if (expanded) return "items-start";
  return "items-center";
}

function resolveHeadlineTextClass(expanded: boolean): string {
  if (expanded) return "select-text whitespace-pre-wrap [overflow-wrap:anywhere]";
  return "truncate";
}

function resolveDefaultExpanded(
  detailMode: ConversationDetailMode,
  isRunning: boolean,
  isError: boolean,
  hasOutput: boolean
): boolean {
  if (isError) return true;
  if (!hasOutput) return false;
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
  const canExpand = Boolean(output) || Boolean(commandText);
  return {
    isRunning,
    isError,
    output,
    commandText,
    headline: resolveCommandHeadline(block, detailMode, isError, t),
    durationText: formatShortDuration(block.meta?.durationMs ?? 0),
    defaultExpanded:
      canExpand && resolveDefaultExpanded(detailMode, isRunning, isError, Boolean(output)),
    canExpand,
  };
}

function canExpandFullOutput(
  isRunning: boolean,
  output: string,
  fullOutput: boolean,
  outputOverflow: boolean
): boolean {
  if (isRunning || !output) return false;
  return fullOutput || outputOverflow || isLongOutputText(output);
}

function TerminalHeadlineButton(p: {
  readonly toolKind: string | undefined;
  readonly isRunning: boolean;
  readonly isError: boolean;
  readonly canExpand: boolean;
  readonly expanded: boolean;
  readonly headline: string;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      disabled={!p.canExpand}
      aria-expanded={p.canExpand && p.expanded}
      onClick={() => {
        if (!p.canExpand || hasActiveTextSelection()) return;
        p.onToggle();
      }}
      className={cn(
        "flex min-w-0 flex-1 cursor-pointer gap-2 py-0.5 text-left text-xs disabled:cursor-default",
        resolveAlignmentClass(p.expanded)
      )}
    >
      <span className={cn("shrink-0", p.expanded && "mt-0.5")}>
        {resolveToolIcon(p.toolKind, p.isRunning, p.isError)}
      </span>
      <span
        className={cn(
          "min-w-0 font-mono text-[12px] leading-relaxed text-foreground/95",
          resolveHeadlineTextClass(p.expanded)
        )}
      >
        {p.headline}
      </span>
    </button>
  );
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
  const [fullOutput, setFullOutput] = useState(false);
  const [outputOverflow, setOutputOverflow] = useState(false);
  const expanded = userExpanded ?? vm.defaultExpanded;
  const canToggleFull = canExpandFullOutput(vm.isRunning, vm.output, fullOutput, outputOverflow);
  const toggleExpanded = () => {
    if (vm.canExpand) setUserExpanded(!expanded);
  };

  return (
    <div
      data-testid={`solir-terminal-tool-${block.id}`}
      className={cn(
        "group/tool w-full min-w-0 max-w-full overflow-hidden rounded-xl border",
        resolveContainerTone(vm.isError)
      )}
    >
      <div
        className={cn(
          "flex w-full min-w-0 justify-between gap-2 px-3 py-1.5",
          resolveAlignmentClass(expanded)
        )}
      >
        <TerminalHeadlineButton
          toolKind={block.meta?.toolKind}
          isRunning={vm.isRunning}
          isError={vm.isError}
          canExpand={vm.canExpand}
          expanded={expanded}
          headline={vm.headline}
          onToggle={toggleExpanded}
        />
        <TerminalHeaderActions
          block={block}
          commandText={vm.commandText}
          output={vm.output}
          durationText={vm.durationText}
          expanded={expanded}
          canExpand={vm.canExpand}
          onToggleExpand={toggleExpanded}
          t={t}
        />
      </div>
      {expanded && (
        <TerminalDrawerBody
          detailMode={detailMode}
          commandText={vm.commandText}
          output={vm.output}
          isRunning={vm.isRunning}
          isError={vm.isError}
          fullOutput={fullOutput}
          onOverflowChange={setOutputOverflow}
        />
      )}
      {expanded && (
        <TerminalExitFooter
          block={block}
          isError={vm.isError}
          canToggleFull={canToggleFull}
          fullOutput={fullOutput}
          onToggleFull={() => setFullOutput(!fullOutput)}
          t={t}
        />
      )}
    </div>
  );
}
